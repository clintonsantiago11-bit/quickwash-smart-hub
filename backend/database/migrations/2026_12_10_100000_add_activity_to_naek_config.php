<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('naek_config', function (Blueprint $table) {
            $table->timestamp('activity_until')->nullable();
            $table->string('active_product', 50)->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('naek_config', function (Blueprint $table) {
            $table->dropColumn(['activity_until', 'active_product']);
        });
    }
};
