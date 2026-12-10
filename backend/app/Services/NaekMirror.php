<?php

namespace App\Services;

use App\Models\NaekConfig;
use App\Models\NaekProduct;
use Illuminate\Support\Facades\DB;

class NaekMirror
{
    public function observe(string $id, array $snapshot): ?array
    {
        return DB::transaction(function () use ($id, $snapshot) {
            NaekConfig::firstOrCreate(['device_id' => $id]);
            $config = NaekConfig::whereKey($id)->lockForUpdate()->firstOrFail();
            $observed = array_filter([
                'shop_name' => $snapshot['shopName'] ?? null,
                'lcd_sleep_min' => isset($snapshot['lcdSleep']) ? (int) $snapshot['lcdSleep'] : null,
            ], fn ($value) => $value !== null);

            if ($config->sync_pending) {
                if (count($observed) === 2 && $this->matches($config, $observed)) {
                    $config->sync_pending = false;
                }
            } else {
                $config->fill($observed);
            }
            $config->fill(array_filter([
                'credits' => $snapshot['credits'] ?? null,
                'total_sales' => $snapshot['totalSales'] ?? null,
            ], fn ($value) => $value !== null));
            $config->last_seen_at = now();
            if (array_key_exists('activity', $snapshot)) {
                $activity = $snapshot['activity'];
                $config->activity_until = $activity ? now()->addSeconds((int) $activity['seconds']) : null;
                $config->active_product = $activity['product'] ?? null;
            }
            $config->save();

            $observedSlots = [];
            foreach ($snapshot['products'] as $index => $product) {
                $slot = (int) ($product['slot'] ?? $index);
                $observedSlots[] = $slot;
                $identity = ['device_id' => $id, 'slot' => $slot];
                $current = NaekProduct::where($identity)->first();
                $editable = [
                    'name' => $product['name'],
                    'rate' => (int) $product['rate'],
                    'duration_seconds' => (int) $product['duration'],
                ];
                if (array_key_exists('pause', $product)) {
                    $editable['pause_enabled'] = (bool) $product['pause'];
                }
                $confirmed = count($editable) === 4 && $current && $this->matches($current, $editable);
                $pending = $current?->sync_pending && !$confirmed;
                DB::table('naek_products')->updateOrInsert($identity, [
                    ...($pending ? [] : $editable),
                    'usage' => $product['usage'],
                    'net' => $product['net'] ?? $current?->net ?? 0,
                    'status' => $product['status'],
                    'sync_pending' => $pending,
                    'updated_at' => now(),
                ]);
            }

            $products = NaekProduct::where('device_id', $id)->whereIn('slot', $observedSlots)->orderBy('slot')->get();
            if (!$config->sync_pending && !$products->contains('sync_pending', true)) {
                return null;
            }

            // The stock save form writes all of its product slots together.
            // An incomplete snapshot must not overwrite the missing slots.
            if ($products->count() !== 3) {
                return null;
            }

            return [
                'config' => $config->only(['shop_name', 'lcd_sleep_min']),
                'products' => $products->map(fn ($product) => $product->only([
                    'slot', 'name', 'rate', 'duration_seconds', 'pause_enabled',
                ]))->values()->all(),
            ];
        }, 3);
    }

    private function matches(object $model, array $values): bool
    {
        foreach ($values as $field => $value) {
            if ($model->{$field} !== $value) {
                return false;
            }
        }

        return true;
    }
}
