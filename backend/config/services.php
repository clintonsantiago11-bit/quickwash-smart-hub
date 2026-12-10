<?php

return [

    /*
    |--------------------------------------------------------------------------
    | NAEK edge agent
    |--------------------------------------------------------------------------
    |
    | Shared secret used by the edge agent to authenticate against
    | POST /api/ingest/naek. It must match NAEK_API_KEY in iot-bridge/.env.
    |
    | There is deliberately NO default. The ingest endpoint is unauthenticated
    | apart from this key and writes sale telemetry into the revenue tables,
    | so an unset key makes the endpoint refuse traffic rather than fall back
    | to a value that is published in the repository.
    |
    */

    'camera' => [
        'device_id' => env('CAMERA_MONITOR_DEVICE_ID', 'esp32_cam_1'),
        'cloud_url' => env('CAMERA_CLOUD_URL'),
        'cloud_key' => env('CAMERA_CLOUD_ADMIN_KEY'),
        'relay_url' => env('CAMERA_RELAY_URL'),
        'relay_key' => env('CAMERA_RELAY_KEY'),
    ],

    'naek' => [
        'ingest_key' => env('NAEK_INGEST_KEY'),
    ],

];
