<?php

namespace Tests\Feature;

use App\Models\Alert;
use App\Models\Device;
use App\Models\Facility;
use App\Services\OutageMonitor;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class OutageMonitorTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        config(['database.default' => 'sqlite', 'database.connections.sqlite.database' => ':memory:']);
        Artisan::call('migrate', ['--force' => true]);
    }

    public function test_stale_devices_raise_one_alert_and_recovery_resolves_it(): void
    {
        $facility = Facility::create(['name' => 'Wash Bay', 'status' => 'active']);
        $device = Device::create([
            'id' => 'wash-node', 'facility_id' => $facility->id, 'name' => 'Wash Controller',
            'type' => 'controller', 'last_seen' => now()->subHour(),
        ]);
        $monitor = app(OutageMonitor::class);
        $monitor->check();
        $this->travel(1)->minutes();
        $monitor->check();

        $this->assertSame(1, Alert::query()->where('type', 'DEVICE_OFFLINE')->count());
        $this->assertDatabaseHas('alerts', ['device_id' => $device->id, 'type' => 'DEVICE_OFFLINE', 'resolved' => false]);

        $device->update(['last_seen' => now()]);
        $this->travel(1)->minutes();
        $monitor->check();
        $this->assertDatabaseHas('alerts', ['device_id' => $device->id, 'type' => 'DEVICE_OFFLINE', 'resolved' => true]);
    }

    public function test_missing_relay_configuration_is_reported_as_an_alert(): void
    {
        $facility = Facility::create(['name' => 'Wash Bay', 'status' => 'active']);
        Device::create([
            'id' => 'esp32_cam_1', 'facility_id' => $facility->id, 'name' => 'Bay Camera', 'type' => 'camera',
        ]);
        config(['services.camera.relay_url' => null, 'services.camera.relay_key' => null]);
        Http::fake();

        app(OutageMonitor::class)->check();

        $this->assertDatabaseHas('alerts', [
            'device_id' => 'esp32_cam_1',
            'type' => 'CAMERA_UNAVAILABLE',
            'message' => 'Camera setup is incomplete. Ask your support team to connect the camera to QuickWash.',
            'resolved' => false,
        ]);
        Http::assertNothingSent();
    }

    public function test_standalone_camera_reports_a_missing_card_and_resolves_after_recovery(): void
    {
        $facility = Facility::create(['name' => 'Wash Bay', 'status' => 'active']);
        Device::create([
            'id' => 'esp32_cam_1', 'facility_id' => $facility->id, 'name' => 'Bay Camera', 'type' => 'camera',
        ]);
        config(['services.camera.cloud_url' => 'https://camera.example.test', 'services.camera.cloud_key' => 'test-key']);
        Http::fake(['camera.example.test/camera/status' => Http::sequence()
            ->push(['reachable' => true, 'card' => false])->push(['reachable' => true, 'card' => true])]);
        $monitor = app(OutageMonitor::class);
        $monitor->check();
        Http::assertSent(fn ($request) => $request->hasHeader('Authorization', 'Bearer test-key'));
        $this->assertDatabaseHas('alerts', [
            'type' => 'CAMERA_UNAVAILABLE', 'message' => 'Insert a memory card and restart the camera to start recording.',
            'resolved' => false,
        ]);

        $this->travel(1)->minutes();
        $monitor->check();
        $this->assertDatabaseHas('alerts', ['type' => 'CAMERA_UNAVAILABLE', 'resolved' => true]);
    }

    public function test_camera_failure_and_recovery_follow_the_authenticated_relay(): void
    {
        $facility = Facility::create(['name' => 'Wash Bay', 'status' => 'active']);
        Device::create([
            'id' => 'esp32_cam_1', 'facility_id' => $facility->id, 'name' => 'Bay Camera', 'type' => 'camera',
        ]);
        config(['services.camera.relay_url' => 'https://relay.example.test', 'services.camera.relay_key' => 'test-key']);
        Http::fake(['relay.example.test/camera/status' => Http::sequence()
            ->push(['reachable' => false], 502)->push(['reachable' => true], 200)]);
        $monitor = app(OutageMonitor::class);

        $monitor->check();
        $this->assertDatabaseHas('alerts', ['device_id' => 'esp32_cam_1', 'type' => 'CAMERA_UNAVAILABLE', 'resolved' => false]);
        Http::assertSent(fn ($request) => $request->hasHeader('x-api-key', 'test-key'));

        $this->travel(1)->minutes();
        $monitor->check();
        $this->assertDatabaseHas('alerts', ['device_id' => 'esp32_cam_1', 'type' => 'CAMERA_UNAVAILABLE', 'resolved' => true]);
    }
}
