#include <Arduino.h>
#include <atomic>
#include <esp_camera.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <Preferences.h>
#include <SD_MMC.h>
#include <esp_system.h>
#include <time.h>

constexpr uint32_t FrameInterval = 500;
constexpr uint32_t PartInterval = 60000;
constexpr size_t FrameLimit = 64 * 1024;
constexpr uint32_t SetupWindow = 5 * 60000;
constexpr uint32_t StatusInterval = 10000;
constexpr char VideoRoot[] = "/quickwash";

struct Recording {
  uint32_t id = 0;
  uint8_t parts = 0;
  uint32_t seconds = 0;
  uint64_t startedAt = 0;
};

struct WifiCredentials {
  char ssid[33];
  char password[65];
};

Preferences recorderSettings;
Preferences networkSettings;
WifiCredentials savedNetwork{};
WifiCredentials newNetwork{};
WebServer setupServer(80);
WiFiClientSecure cloudClient;
HTTPClient cloudRequest;
String cloudUrl, deviceKey, certificate, setupPassword, setupToken;
SemaphoreHandle_t latestFrameLock;
SemaphoreHandle_t recordingLock;
uint8_t *latestFrame, *sendingFrame;
size_t latestSize;
uint32_t frameVersion;
Recording current, completed;
File partFile;
uint32_t clipStart, partStart, nextCapture, nextCardCheck;
bool cameraReady = false;
bool partHealthy = false;
std::atomic<bool> cardReady{false}, isRecording{false};
std::atomic<uint32_t> preferredMinutes{30};
uint32_t uploadingId = 0;
uint32_t uploadPart = 0;
uint32_t acknowledged = 0;
uint32_t portalStart = 0;
bool portalOpen = false;
bool joining = false;
bool savedSuccessfully = false;
bool connectionFailed = false;
uint32_t joiningSince = 0;

String clipPath(uint32_t id) { return String(VideoRoot) + "/" + String(id); }
String partPath(uint32_t id, uint8_t part) { return clipPath(id) + "/" + String(part) + ".bin"; }
String manifestPath(uint32_t id) { return clipPath(id) + "/ready"; }

bool connected() {
  return WiFi.status() == WL_CONNECTED && uint32_t(WiFi.localIP()) != 0;
}

bool initialiseCamera() {
  camera_config_t config{};
  config.pin_d0 = 5;
  config.pin_d1 = 18;
  config.pin_d2 = 19;
  config.pin_d3 = 21;
  config.pin_d4 = 36;
  config.pin_d5 = 39;
  config.pin_d6 = 34;
  config.pin_d7 = 35;
  config.pin_xclk = 0;
  config.pin_pclk = 22;
  config.pin_vsync = 25;
  config.pin_href = 23;
  config.pin_sccb_sda = 26;
  config.pin_sccb_scl = 27;
  config.pin_pwdn = 32;
  config.pin_reset = -1;
  config.ledc_timer = LEDC_TIMER_0;
  config.ledc_channel = LEDC_CHANNEL_0;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.frame_size = FRAMESIZE_QVGA;
  config.jpeg_quality = 18;
  config.fb_count = 1;
  config.fb_location = psramFound() ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
  config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  esp_err_t result = esp_camera_init(&config);
  if (result != ESP_OK) Serial.printf("Camera could not start: %s\n", esp_err_to_name(result));
  return result == ESP_OK;
}

bool writeManifest(const Recording &clip) {
  String path = manifestPath(clip.id);
  String staging = path + ".tmp";
  File file = SD_MMC.open(staging, FILE_WRITE);
  if (!file) return false;
  const bool written = file.write(reinterpret_cast<const uint8_t *>(&clip), sizeof(clip)) == sizeof(clip);
  file.close();
  return written && SD_MMC.rename(staging, path);
}

Recording readManifest(uint32_t id) {
  Recording clip;
  File file = SD_MMC.open(manifestPath(id));
  if (file && file.read(reinterpret_cast<uint8_t *>(&clip), sizeof(clip)) == sizeof(clip) &&
      clip.id == id && clip.parts > 0 && clip.parts <= 60 && clip.seconds == clip.parts * 60) return clip;
  return {};
}

void removeClip(uint32_t id) {
  File folder = SD_MMC.open(clipPath(id));
  if (!folder) return;
  for (File file = folder.openNextFile(); file; file = folder.openNextFile()) {
    String path = file.path();
    file.close();
    SD_MMC.remove(path);
  }
  folder.close();
  SD_MMC.rmdir(clipPath(id));
}

void pruneCard() {
  File root = SD_MMC.open(VideoRoot);
  if (!root) return;
  for (File folder = root.openNextFile(); folder; folder = root.openNextFile()) {
    const uint32_t id = strtoul(folder.name(), nullptr, 10);
    const bool directory = folder.isDirectory();
    folder.close();
    if (directory && id && id != current.id && id != completed.id && id != uploadingId) removeClip(id);
  }
}

void recoverCard() {
  SD_MMC.mkdir(VideoRoot);
  File root = SD_MMC.open(VideoRoot);
  if (!root) return;
  uint32_t highest = recorderSettings.getUInt("sequence", 0);
  Recording latest;
  for (File folder = root.openNextFile(); folder; folder = root.openNextFile()) {
    const uint32_t id = strtoul(folder.name(), nullptr, 10);
    const bool directory = folder.isDirectory();
    folder.close();
    if (!directory || !id) continue;
    highest = max(highest, id);
    Recording clip = readManifest(id);
    if (!clip.id) {
      clip.id = id;
      while (clip.parts < 60 && SD_MMC.exists(partPath(id, clip.parts))) ++clip.parts;
      clip.seconds = clip.parts * 60;
      if (!clip.parts || !writeManifest(clip)) continue;
    }
    if (clip.id > latest.id) latest = clip;
  }
  if (highest > recorderSettings.getUInt("sequence", 0)) recorderSettings.putUInt("sequence", highest);
  xSemaphoreTake(recordingLock, portMAX_DELAY);
  completed = latest;
  pruneCard();
  xSemaphoreGive(recordingLock);
}

bool openPart(uint32_t now) {
  String target = partPath(current.id, current.parts) + ".tmp";
  partFile = SD_MMC.open(target, FILE_WRITE);
  partStart = now;
  partHealthy = bool(partFile);
  return partHealthy;
}

void completeClip() {
  isRecording = false;
  xSemaphoreTake(recordingLock, portMAX_DELAY);
  if (current.parts && writeManifest(current)) completed = current;
  current = {};
  pruneCard();
  xSemaphoreGive(recordingLock);
}

bool startClip(uint32_t now) {
  const uint32_t id = recorderSettings.getUInt("sequence", 0) + 1;
  if (!id || !recorderSettings.putUInt("sequence", id) || !SD_MMC.mkdir(clipPath(id))) return false;
  const time_t wallClock = time(nullptr);
  current = {id, 0, 0, wallClock > 1700000000 ? uint64_t(wallClock) * 1000 : 0};
  clipStart = now;
  if (openPart(now)) {
    isRecording = true;
    return true;
  }
  completeClip();
  return false;
}

void rotateRecording(uint32_t now, uint32_t &clipMinutes) {
  if (!cardReady || !cameraReady) return;
  if (!current.id) {
    if (int32_t(now - nextCardCheck) < 0) return;
    clipMinutes = preferredMinutes.load();
    if (!startClip(now)) nextCardCheck = now + 5000;
    return;
  }
  if (now - partStart < PartInterval && partHealthy) return;
  const String target = partPath(current.id, current.parts);
  const bool hasData = partFile && partFile.size() > 0;
  partFile.close();
  if (partHealthy && hasData && SD_MMC.rename(target + ".tmp", target)) {
    ++current.parts;
    current.seconds = current.parts * 60;
  } else {
    Serial.println("Could not save a recording part.");
    completeClip();
    nextCardCheck = now + 5000;
    return;
  }
  if (current.parts >= clipMinutes || now - clipStart >= clipMinutes * PartInterval) {
    completeClip();
    clipMinutes = preferredMinutes.load();
    if (!startClip(now)) nextCardCheck = now + 5000;
  } else if (!openPart(now)) {
    completeClip();
    nextCardCheck = now + 5000;
  }
}

void capture(uint32_t now) {
  camera_fb_t *frame = esp_camera_fb_get();
  if (!frame) return;
  if (frame->format == PIXFORMAT_JPEG && frame->len >= 4 && frame->len <= FrameLimit && frame->buf[0] == 255 && frame->buf[1] == 216 && frame->buf[frame->len - 2] == 255 && frame->buf[frame->len - 1] == 217) {
    if (partFile && partHealthy) {
      const uint32_t header[] = {now - partStart, static_cast<uint32_t>(frame->len)};
      partHealthy = partFile.write(reinterpret_cast<const uint8_t *>(header), sizeof(header)) == sizeof(header)
        && partFile.write(frame->buf, frame->len) == frame->len;
    }
    if (latestFrame) {
      xSemaphoreTake(latestFrameLock, portMAX_DELAY);
      memcpy(latestFrame, frame->buf, frame->len);
      latestSize = frame->len;
      ++frameVersion;
      xSemaphoreGive(latestFrameLock);
    }
  }
  esp_camera_fb_return(frame);
}

void beginSavedNetwork() {
  if (savedNetwork.ssid[0]) WiFi.begin(savedNetwork.ssid, savedNetwork.password);
}

bool isSetupRequest() {
  return portalOpen && setupServer.client().localIP() == WiFi.softAPIP();
}

String escapeHtml(String value) {
  value.replace("&", "&amp;");
  value.replace("<", "&lt;");
  value.replace(">", "&gt;");
  value.replace("\"", "&quot;");
  value.replace("'", "&#39;");
  return value;
}

void showSetup() {
  if (!isSetupRequest()) { setupServer.send(404); return; }
  String page = "<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
    "<title>QuickWash Camera Wi-Fi</title><style>body{margin:3rem auto;padding:1rem;max-width:28rem;font:1rem system-ui}"
    "label,input,button{display:block;width:100%;box-sizing:border-box;margin:.6rem 0}input,button{min-height:44px}</style>"
    "<h1>Camera Wi-Fi</h1>";
  if (joining) page += "<p>Connecting to Wi-Fi. <a href='/'>Check again</a>.</p>";
  else if (savedSuccessfully) page += "<p>Wi-Fi saved. Return to your usual network and open QuickWash.</p>";
  else if (connectionFailed) page += "<p>Could not connect. Check the network name and password. Your old settings were kept.</p>";
  page += "<form action='/wifi' method=post><input type=hidden name=token value='" + setupToken + "'>"
    "<label>Wi-Fi name<input name=ssid list=networks maxlength=32 required></label><datalist id=networks>";
  const int networks = WiFi.scanComplete();
  for (int i = 0; i < networks && i < 24; ++i) page += "<option value='" + escapeHtml(WiFi.SSID(i)) + "'>";
  page += "</datalist>"
    "<label>Wi-Fi password<input name=password type=password maxlength=64 autocomplete=new-password></label>"
    "<button>Connect camera</button></form></html>";
  setupServer.sendHeader("Cache-Control", "no-store");
  setupServer.send(200, "text/html; charset=utf-8", page);
}

void saveNetwork() {
  if (!isSetupRequest() || setupServer.arg("token") != setupToken) { setupServer.send(403); return; }
  const String ssid = setupServer.arg("ssid");
  const String password = setupServer.arg("password");
  if (joining || !ssid.length() || ssid.length() > 32 || password.length() > 64) { setupServer.send(400); return; }
  ssid.toCharArray(newNetwork.ssid, sizeof(newNetwork.ssid));
  password.toCharArray(newNetwork.password, sizeof(newNetwork.password));
  joining = true;
  joiningSince = millis();
  savedSuccessfully = connectionFailed = false;
  setupServer.sendHeader("Location", "/");
  setupServer.send(303);
  WiFi.disconnect();
  WiFi.begin(newNetwork.ssid, newNetwork.password);
}

void servicePortal() {
  if (portalOpen) {
    setupServer.handleClient();
    if (!joining && millis() - portalStart >= SetupWindow) {
      portalOpen = false;
      setupServer.stop();
      WiFi.softAPdisconnect(true);
      WiFi.mode(WIFI_STA);
    }
  }
  if (!joining) return;
  if (connected() && WiFi.SSID() == newNetwork.ssid) {
    if (networkSettings.putBytes("wifi", &newNetwork, sizeof(newNetwork)) == sizeof(newNetwork)) {
      savedNetwork = newNetwork;
      savedSuccessfully = true;
      joining = false;
      memset(&newNetwork, 0, sizeof(newNetwork));
      return;
    }
  } else if (millis() - joiningSince < 30000) return;
  joining = false;
  connectionFailed = true;
  memset(&newNetwork, 0, sizeof(newNetwork));
  WiFi.disconnect();
  beginSavedNetwork();
}

bool startRequest(const String &path, const char *type) {
  if (!connected() || joining || !cloudUrl.startsWith("https://") || !deviceKey.length() || !certificate.length()) return false;
  if (time(nullptr) < 1700000000) return false;
  cloudRequest.end();
  cloudClient.setCACert(certificate.c_str());
  cloudClient.setHandshakeTimeout(5);
  HTTPClient &http = cloudRequest;
  http.setReuse(true);
  http.setConnectTimeout(3000);
  http.setTimeout(4500);
  if (!http.begin(cloudClient, cloudUrl + path)) return false;
  http.addHeader("Authorization", "Bearer " + deviceKey);
  http.addHeader("Content-Type", type);
  return true;
}

int postStatus(bool &live) {
  xSemaphoreTake(recordingLock, portMAX_DELAY);
  const bool pending = completed.id && completed.id != acknowledged;
  xSemaphoreGive(recordingLock);
  char body[90];
  snprintf(body, sizeof(body), "{\"card\":%s,\"recording\":%s,\"pending\":%s}",
           cardReady ? "true" : "false", isRecording ? "true" : "false", pending ? "true" : "false");
  HTTPClient &http = cloudRequest;
  if (!startRequest("/device/status", "application/json")) return 0;
  const int result = http.POST(body);
  if (result == 200) {
    const String reply = http.getString();
    const uint32_t minutes = reply.indexOf("\"minutes\":60") >= 0 ? 60 : 30;
    if (preferredMinutes.exchange(minutes) != minutes) networkSettings.putUInt("minutes", minutes);
    live = reply.indexOf("\"live\":true") >= 0;
  }
  return result;
}

bool sendLiveFrame(uint32_t &lastSent, bool &live) {
  if (!sendingFrame) return false;
  xSemaphoreTake(latestFrameLock, portMAX_DELAY);
  const uint32_t version = frameVersion;
  const size_t length = lastSent == version ? 0 : latestSize;
  if (length) memcpy(sendingFrame, latestFrame, length);
  xSemaphoreGive(latestFrameLock);
  if (!length) return true;
  HTTPClient &http = cloudRequest;
  if (!startRequest("/device/frame", "image/jpeg")) return false;
  const int result = http.POST(sendingFrame, length);
  if (result != 200) {
    cloudClient.stop();
    return false;
  }
  live = http.getString().indexOf("\"live\":true") >= 0;
  lastSent = version;
  return true;
}

void sendRecordingPart() {
  xSemaphoreTake(recordingLock, portMAX_DELAY);
  const Recording clip = completed;
  if (!clip.id || clip.id == acknowledged) {
    xSemaphoreGive(recordingLock);
    return;
  }
  static uint32_t activeUpload = 0;
  if (activeUpload != clip.id) {
    activeUpload = clip.id;
    uploadPart = 0;
  }
  uploadingId = clip.id;
  File file;
  if (uploadPart < clip.parts) file = SD_MMC.open(partPath(clip.id, uploadPart));
  xSemaphoreGive(recordingLock);

  HTTPClient &http = cloudRequest;
  const bool publishing = uploadPart >= clip.parts;
  int result = 0;
  if (!publishing && file && startRequest("/device/recording/" + String(clip.id) + "/part/" + String(uploadPart), "application/octet-stream")) {
    result = http.sendRequest("PUT", &file, file.size());
  } else if (publishing && startRequest("/device/recording/complete", "application/json")) {
    char body[150];
    snprintf(body, sizeof(body), "{\"id\":\"%lu\",\"parts\":%u,\"seconds\":%lu,\"startedAt\":%llu}",
             (unsigned long)clip.id, clip.parts, (unsigned long)clip.seconds, (unsigned long long)clip.startedAt);
    result = http.POST(body);
  }
  file.close();
  xSemaphoreTake(recordingLock, portMAX_DELAY);
  uploadingId = 0;
  if (result == 200 && publishing) {
    acknowledged = clip.id;
    networkSettings.putUInt("uploaded", acknowledged);
  } else if (result == 200) {
    ++uploadPart;
  } else if (result == 409) {
    uploadPart = 0;
  }
  xSemaphoreGive(recordingLock);
}

void provisionFactory() {
  if (!Serial.available()) return;
  String command = Serial.readStringUntil('\n');
  command.trim();
  if (command != "FACTORY") return;
  Serial.println("Enter HTTPS worker URL, device key, setup password, and base64 certificate body on separate lines.");
  Serial.setTimeout(45000);
  String url = Serial.readStringUntil('\n'); url.trim();
  String key = Serial.readStringUntil('\n'); key.trim();
  String password = Serial.readStringUntil('\n'); password.trim();
  String pem = Serial.readStringUntil('\n'); pem.trim();
  Serial.setTimeout(50);
  if (!url.startsWith("https://") || url.endsWith("/") || key.length() < 32 ||
      password.length() < 12 || password.length() > 63 || pem.length() < 200 || pem.length() > 3800) {
    Serial.println("Factory setup was not saved.");
    return;
  }
  String formatted = "-----BEGIN CERTIFICATE-----\n";
  for (size_t offset = 0; offset < pem.length(); offset += 64) formatted += pem.substring(offset, offset + 64) + "\n";
  formatted += "-----END CERTIFICATE-----\n";
  if (!networkSettings.putString("url", url) || !networkSettings.putString("setup", password) ||
      !networkSettings.putString("certificate", formatted) || !networkSettings.putString("key", key)) {
    Serial.println("Factory setup could not be stored.");
    return;
  }
  Serial.println("Factory setup saved. Restart the camera.");
}

void networkTask(void *) {
  networkSettings.begin("quickwash", false);
  const char *wifiKey = networkSettings.getBytesLength("wifi") == sizeof(savedNetwork) ? "wifi" : "network";
  if (networkSettings.getBytesLength(wifiKey) == sizeof(savedNetwork)) {
    networkSettings.getBytes(wifiKey, &savedNetwork, sizeof(savedNetwork));
  }
  cloudUrl = networkSettings.getString("url");
  deviceKey = networkSettings.getString("key");
  setupPassword = networkSettings.getString("setup");
  certificate = networkSettings.getString("certificate");
  preferredMinutes = networkSettings.getUInt("minutes", 30) == 60 ? 60 : 30;
  acknowledged = networkSettings.getUInt("uploaded", 0);
  WiFi.persistent(false);
  WiFi.setHostname("quickwash-camera");
  WiFi.mode(setupPassword.length() >= 12 ? WIFI_AP_STA : WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);
  beginSavedNetwork();
  if (setupPassword.length() >= 12) {
    char name[32];
    snprintf(name, sizeof(name), "QuickWash-Camera-%06llX", ESP.getEfuseMac() & 0xffffffULL);
    portalOpen = WiFi.softAP(name, setupPassword.c_str());
    portalStart = millis();
    if (portalOpen) {
      char token[25];
      snprintf(token, sizeof(token), "%08lx%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random(), (unsigned long)esp_random());
      setupToken = token;
      setupServer.on("/", HTTP_GET, showSetup);
      setupServer.on("/wifi", HTTP_POST, saveNetwork);
      setupServer.begin();
      WiFi.scanNetworks(true);
      Serial.printf("Camera setup network: %s\n", name);
    }
  }
  configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");
  uint32_t nextStatus = 0, nextLive = 0, nextUpload = 0, lastSent = 0;
  bool live = false;
  for (;;) {
    if (!deviceKey.length()) provisionFactory();
    servicePortal();
    const uint32_t now = millis();
    if (int32_t(now - nextStatus) >= 0) {
      if (postStatus(live) != 200) live = false;
      nextStatus = millis() + StatusInterval;
    }
    if (live && int32_t(now - nextLive) >= 0) {
      const bool sent = sendLiveFrame(lastSent, live);
      nextLive = sent ? now + FrameInterval : millis() + 1500;
    }
    if (!live && cardReady && connected() && int32_t(now - nextUpload) >= 0) {
      sendRecordingPart();
      nextUpload = millis() + 500;
    }
    delay(20);
  }
}

void setup() {
  Serial.begin(115200);
  Serial.setTimeout(50);
  latestFrameLock = xSemaphoreCreateMutex();
  recordingLock = xSemaphoreCreateMutex();
  latestFrame = static_cast<uint8_t *>(ps_malloc(FrameLimit));
  sendingFrame = static_cast<uint8_t *>(ps_malloc(FrameLimit));
  recorderSettings.begin("qw-recordings", false);
  cameraReady = initialiseCamera();
  cardReady = SD_MMC.begin("/sdcard", true, false) && SD_MMC.cardType() != CARD_NONE;
  if (cardReady) recoverCard();
  else Serial.println("Insert a memory card and restart to enable recording.");
  xTaskCreatePinnedToCore(networkTask, "camera-network", 12288, nullptr, 1, nullptr, 0);
}

void loop() {
  static uint32_t clipMinutes = 30;
  const uint32_t now = millis();
  rotateRecording(now, clipMinutes);
  if (cameraReady && int32_t(now - nextCapture) >= 0) {
    nextCapture = now + FrameInterval;
    capture(now);
  }
  delay(10);
}
