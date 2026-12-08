<?php

namespace App\Services;

use App\Models\Alert;
use App\Models\Device;
use App\Models\SystemSetting;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;

class OutageMonitor
{
    public function check(): void
    {
        if (Cache::has('outages.checked')) {
            return;
        }

        Cache::lock('outages.monitor', 30)->get(function () {
            if (Cache::has('outages.checked')) {
                return;
            }

            $cutoff = now()->subSeconds(SystemSetting::config()->stale_device_seconds);
            $changed = false;
            foreach (Device::where('type', '!=', 'camera')->whereNotNull('last_seen')->cursor() as $device) {
                $changed = $this->updateAlert(
                    $device,
                    'DEVICE_OFFLINE',
                    $device->last_seen->lt($cutoff) ? "{$device->name} stopped reporting. Check its power, Wi-Fi, and IoT bridge." : null,
                ) || $changed;
            }

            $url = config('services.camera.relay_url');
            $camera = Device::where('type', 'camera')->find(config('services.camera.device_id'));
            if ($camera) {
                $changed = $this->updateAlert($camera, 'CAMERA_UNAVAILABLE', $this->cameraProblem($url)) || $changed;
            }

            if ($changed) {
                Cache::forget('alerts.index');
            }

            Cache::put('outages.checked', true, 45);
        });
    }

    private function cameraProblem(?string $url): ?string
    {
        if (!$url) {
            return 'Camera monitoring is missing its relay URL. Ask an admin to configure the camera relay.';
        }

        $key = config('services.camera.relay_key');
        if (!$key) {
            return 'Camera relay credentials are missing. Ask an admin to check the relay configuration.';
        }

        try {
            $response = Http::withHeaders(['x-api-key' => $key])->withoutRedirecting()
                ->connectTimeout(2)->timeout(4)->get(rtrim($url, '/') . '/camera/status');

            if ($response->successful() && $response->json('reachable') === true) {
                return null;
            }

            if (in_array($response->status(), [401, 403], true)) {
                return 'Camera relay rejected the monitoring credentials. Ask an admin to check the relay key.';
            }
        } catch (ConnectionException) {
            return 'Camera relay cannot be reached. Check the bridge, tunnel, and site internet connection.';
        }

        return 'The camera did not respond through the relay. Check the camera power and local network.';
    }

    private function updateAlert(Device $device, string $type, ?string $message): bool
    {
        $active = Alert::where('device_id', $device->id)->where('type', $type)->where('resolved', false);

        if ($message === null) {
            return $active->update(['resolved' => true, 'resolved_at' => now()]) > 0;
        }

        $existing = $active->first();
        if ($existing) {
            if ($existing->message === $message) {
                return false;
            }

            return $existing->update(['message' => $message]);
        }

        $device->alerts()->create(['type' => $type, 'severity' => 'warning', 'message' => $message]);
        return true;
    }
}
