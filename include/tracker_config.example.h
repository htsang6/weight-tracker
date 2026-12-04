#pragma once

// Copy this file to tracker_config.h and fill in your deployment values.
constexpr char WIFI_SSID[] = "UWNet";
constexpr char WIFI_PASSWORD[] = "";  // An empty string joins an open network.
constexpr char UPLOAD_URL[] = "https://weight-tracker.YOUR-SUBDOMAIN.workers.dev/api/readings";
constexpr char DEVICE_TOKEN[] = "";  // Same 64 hexadecimal characters as the Worker secret.
