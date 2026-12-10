<?php

namespace Tests\Feature;

use App\Http\Controllers\Api\NaekConfigController;
use App\Http\Controllers\Api\NaekIngestController;
use App\Models\NaekConfig;
use App\Models\NaekProduct;
use App\Services\NaekMirror;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Artisan;
use Tests\TestCase;

class NaekMirrorTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        config([
            'database.default' => 'sqlite',
            'database.connections.sqlite.database' => ':memory:',
            'services.naek.ingest_key' => 'local-test-key',
        ]);
        Artisan::call('migrate', ['--force' => true]);
        \App\Models\Facility::create(['name' => 'Wash Bay', 'status' => 'active']);
    }

    public function test_ingest_updates_bay_activity_and_only_clears_edits_seen_on_the_timer(): void
    {
        $snapshot = [
            'shopName' => 'QuickWash', 'lcdSleep' => 30, 'credits' => 5, 'totalSales' => 20,
            'activity' => ['seconds' => 20, 'product' => 'Water'],
            'products' => [
                ['slot' => 0, 'name' => 'Water', 'rate' => 10, 'duration' => 30, 'status' => 'OFF', 'usage' => 2, 'net' => 20, 'pause' => true],
                ['slot' => 1, 'name' => 'Soap', 'rate' => 15, 'duration' => 45, 'status' => 'OFF', 'usage' => 0, 'net' => 0, 'pause' => true],
                ['slot' => 2, 'name' => 'Dry', 'rate' => 20, 'duration' => 60, 'status' => 'OFF', 'usage' => 0, 'net' => 0, 'pause' => true],
            ],
        ];
        $ingest = function (array $snapshot) {
            $request = Request::create('/api/ingest/naek', 'POST', [
                'deviceId' => 'naek_carwash_1', 'snapshot' => $snapshot, 'events' => [],
            ], [], [], ['HTTP_X_API_KEY' => 'local-test-key']);
            return app(NaekIngestController::class)->store($request, app(NaekMirror::class))->getData(true);
        };

        $this->assertNull($ingest($snapshot)['pending']);
        $activity = NaekConfig::findOrFail('naek_carwash_1')->activity();
        $this->assertSame(5, $activity['credits']);
        $this->assertSame('Water', $activity['active_product']);
        $this->assertNotNull($activity['activity_until']);

        $request = Request::create('/api/naek/config', 'PUT', [
            'products' => [['slot' => 0, 'name' => 'Water', 'rate' => 12, 'duration_seconds' => 30, 'pause_enabled' => true]],
        ]);
        app(NaekConfigController::class)->update($request);
        $snapshot['products'][0]['usage'] = 3;
        $pending = $ingest($snapshot)['pending'];
        $this->assertSame(12, $pending['products'][0]['rate']);
        $this->assertSame(15, $pending['products'][1]['rate']);
        $this->assertSame(3, NaekProduct::where('slot', 0)->firstOrFail()->usage);
        $this->assertSame(0, \App\Models\AuditLog::count());

        $snapshot['products'][0]['rate'] = 12;
        $snapshot['activity'] = null;
        $snapshot['credits'] = 0;
        $this->assertNull($ingest($snapshot)['pending']);
        $this->assertFalse(NaekProduct::where('slot', 0)->firstOrFail()->sync_pending);
        $this->assertNull(NaekConfig::findOrFail('naek_carwash_1')->activity_until);
    }
}
