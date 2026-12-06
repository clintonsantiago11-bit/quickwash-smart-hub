<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Device;
use App\Models\SystemSetting;
use App\Models\AuditLog;
use App\Services\MqttService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

class DeviceController extends Controller
{
    public function index()
    {
        $onlineCutoff = now()->subSeconds(SystemSetting::config()->stale_device_seconds);

        $devices = Device::all()->map(function ($device) use ($onlineCutoff) {
            $lastSeen = $device->last_seen;
            $online = $lastSeen !== null && $lastSeen->gte($onlineCutoff);

            return [
                'id' => $device->id,
                'name' => $device->name,
                'type' => $device->type,
                'ip' => $device->ip_address,
                'status' => $online ? 'online' : 'offline',
                'last_seen' => $lastSeen?->toIso8601String(),
                'uptime' => $lastSeen ? $lastSeen->diffForHumans() : '0m',
                'lastPing' => $lastSeen ? $lastSeen->diffForHumans() : 'never',
            ];
        });

        return response()->json($devices);
    }

    public function show($device)
    {
        $device = Device::findOrFail($device);
        $settings = SystemSetting::config();
        $levels = $device->sensorLogs()->whereNotNull('water_level')->latest('recorded_at')->first();
        $flow = $device->sensorLogs()->whereNotNull('flow_rate')->latest('recorded_at')->first();
        $alerts = $device->alerts()->orderBy('resolved')->latest()->limit(10)
            ->get(['id', 'message', 'severity', 'resolved']);
        $lastSeen = $device->last_seen;

        return response()->json(array_merge($device->toArray(), [
            'online' => $lastSeen !== null && $lastSeen->gte(now()->subSeconds($settings->stale_device_seconds)),
            'stale_seconds' => $settings->stale_device_seconds,
            'levels' => $levels ? [
                'recorded_at' => $levels->recorded_at?->toIso8601String(),
                'water' => $levels->water_level,
                'soap_a' => $levels->soap_a_level,
                'soap_b' => $levels->soap_b_level,
            ] : null,
            'flow' => $flow ? [
                'recorded_at' => $flow->recorded_at?->toIso8601String(),
                'litres_per_minute' => $flow->flow_rate,
                'temperature' => $flow->temperature,
            ] : null,
            'thresholds' => ['water' => $settings->low_water_pct, 'soap' => $settings->low_soap_pct],
            'alerts' => $alerts,
        ]));
    }

    public function sendCommand(Request $request, $device)
    {
        $request->validate(['action' => 'required|string|in:trigger_wash,reset_jam,emergency_stop']);

        $device = Device::findOrFail($device);
        $topic = config('mqtt.topic_prefix') . '/command/' . $device->id;

        $payload = json_encode([
            'action' => $request->action,
            'timestamp' => now()->timestamp,
        ]);

        // Publish the command to the MQTT broker so the hardware receives it
        $published = false;
        try {
            $mqtt = app(MqttService::class);
            if ($mqtt->connect()) {
                $mqtt->publish($topic, $payload);
                $mqtt->disconnect();
                $published = true;
            }
        } catch (\Throwable $e) {
            Log::error("Failed to publish MQTT command: {$e->getMessage()}");
        }

        $commandLabels = [
            'trigger_wash' => 'Started a wash cycle',
            'reset_jam' => 'Cleared the jam alarm',
            'emergency_stop' => 'Pressed the emergency stop',
        ];

        AuditLog::create([
            'user_id' => $request->user()->id,
            'user' => $request->user()->full_name,
            'ip_address' => $request->ip(),
            'action' => 'DEVICE_COMMAND',
            'details' => ($commandLabels[$request->action] ?? "Sent command '{$request->action}'") . " on the {$device->name}",
        ]);

        return response()->json([
            'success' => $published,
            'topic' => $topic,
            'payload' => $payload,
        ], $published ? 200 : 502);
    }
}
