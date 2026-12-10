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
                    $device->last_seen->lt($cutoff) ? "{$device->name} stopped sending updates. Check its power and Wi-Fi." : null,
                ) || $changed;
            }

            $cloudUrl = config('services.camera.cloud_url');
            $url = $cloudUrl ?: config('services.camera.relay_url');
            $camera = Device::where('type', 'camera')->find(config('services.camera.device_id'));
            if ($camera) {
                $changed = $this->updateAlert($camera, 'CAMERA_UNAVAILABLE', $this->cameraProblem($url, (bool) $cloudUrl)) || $changed;
            }

            if ($changed) {
                Cache::forget('alerts.index');
            }

            Cache::put('outages.checked', true, 45);
        });
    }

    private function cameraProblem(?string $url, bool $standalone): ?string
    {
        if (!$url) {
            return 'Camera setup is incomplete. Ask your support team to connect the camera to QuickWash.';
        }

        $key = config($standalone ? 'services.camera.cloud_key' : 'services.camera.relay_key');
        if (!$key) {
            return 'Camera setup is incomplete. Ask your support team to finish the connection.';
        }

        try {
            $response = Http::withHeaders($standalone ? ['Authorization' => 'Bearer ' . $key] : ['x-api-key' => $key])->withoutRedirecting()
                ->connectTimeout(2)->timeout(4)->get(rtrim($url, '/') . '/camera/status');

            if ($response->successful() && $response->json('reachable') === true) {
                if ($standalone && $response->json('card') === false) {
                    return 'Insert a memory card and restart the camera to start recording.';
                }
                return null;
            }

            if (in_array($response->status(), [401, 403], true)) {
                return 'QuickWash could not connect to the camera. Ask your support team to check the connection.';
            }
        } catch (ConnectionException) {
            return 'QuickWash cannot reach the camera. Check the internet connection at the shop.';
        }

        return 'The camera is not responding. Check its power and Wi-Fi.';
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
