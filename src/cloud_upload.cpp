#include "cloud_upload.h"

#include <Arduino.h>
#include <esp_mac.h>

#if __has_include("tracker_config.h")
#include "tracker_config.h"

#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <WiFi.h>
#include <ctime>
#include <sys/time.h>

namespace {
constexpr uint32_t UPLOAD_INTERVAL_MS = 10000;
constexpr uint32_t RECONNECT_INTERVAL_MS = 30000;
constexpr uint32_t MAX_SAMPLE_AGE_MS = 600;
constexpr time_t EARLIEST_VALID_TIME = 1735689600;  // 2025-01-01 UTC
constexpr size_t SAMPLE_COUNT = 20;
static_assert(sizeof(DEVICE_TOKEN) == 65, "Set DEVICE_TOKEN to a 64-character hex token.");

struct Reading {
  long samples[SAMPLE_COUNT];
  uint32_t startedAt;
  uint32_t sampledAt;
  bool valid;
};

QueueHandle_t latestReading = nullptr;
long samples[SAMPLE_COUNT]{};
uint32_t sampleTimes[SAMPLE_COUNT]{};
size_t nextSample = 0;
size_t samplesCollected = 0;
uint32_t lastSampleAt = 0;

void upload(const Reading &reading) {
  timeval clock{};
  gettimeofday(&clock, nullptr);
  const int64_t unixMs = static_cast<int64_t>(clock.tv_sec) * 1000 + clock.tv_usec / 1000;
  const uint32_t now = millis();
  const int64_t startedAt = unixMs - (now - reading.startedAt);
  const int64_t sampledAt = unixMs - (now - reading.sampledAt);
  char times[96];
  snprintf(times, sizeof(times), "{\"startedAt\":%lld,\"sampledAt\":%lld,\"samples\":[",
           static_cast<long long>(startedAt), static_cast<long long>(sampledAt));
  String payload;
  payload.reserve(300);
  payload = times;
  for (size_t i = 0; i < SAMPLE_COUNT; ++i) {
    if (i > 0) payload += ',';
    payload += reading.samples[i];
  }
  payload += "]}";

  NetworkClientSecure client;
  client.useBuiltinCACertBundle();
  client.setHandshakeTimeout(5);

  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(5000);
  if (!http.begin(client, UPLOAD_URL)) {
    Serial.println("# Cloud upload could not open the configured HTTPS URL.");
    return;
  }
  http.setUserAgent("WeightTracker-ESP32/1.0");
  http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
  http.addHeader("Content-Type", "application/json");
  const int status = http.POST(payload);
  http.end();
  Serial.printf("# Cloud upload %s (%d)\n", status == 204 ? "OK" : "failed", status);
}

void uploadTask(void *) {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  uint32_t lastConnectAttempt = millis();
  uint32_t lastUploadAttempt = millis() - UPLOAD_INTERVAL_MS;
  bool timeSyncStarted = false;

  for (;;) {
    const uint32_t now = millis();
    if (WiFi.status() != WL_CONNECTED) {
      if (now - lastConnectAttempt >= RECONNECT_INTERVAL_MS) {
        WiFi.reconnect();
        lastConnectAttempt = now;
        Serial.println("# Waiting for Wi-Fi. Check the SSID and device registration.");
      }
    } else {
      if (!timeSyncStarted) {
        configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");
        timeSyncStarted = true;
      }
      if (now - lastUploadAttempt >= UPLOAD_INTERVAL_MS) {
        lastUploadAttempt = now;
        Reading reading{};
        if (time(nullptr) < EARLIEST_VALID_TIME) {
          Serial.println("# Waiting for network time before HTTPS upload.");
        } else if (xQueuePeek(latestReading, &reading, 0) && reading.valid &&
                   millis() - reading.sampledAt < MAX_SAMPLE_AGE_MS) {
          upload(reading);
        }
      }
    }
    vTaskDelay(pdMS_TO_TICKS(250));
  }
}
}  // namespace
#endif

void startCloudUpload() {
  uint8_t mac[6];
  if (esp_read_mac(mac, ESP_MAC_WIFI_STA) == ESP_OK) {
    Serial.printf("# Wi-Fi MAC %02X:%02X:%02X:%02X:%02X:%02X\n",
                  mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  }

#if __has_include("tracker_config.h")
  if (!String(UPLOAD_URL).startsWith("https://")) {
    Serial.println("# Cloud upload requires an HTTPS URL.");
    return;
  }
  latestReading = xQueueCreate(1, sizeof(Reading));
  if (latestReading == nullptr) {
    Serial.println("# Could not allocate the cloud upload queue.");
    return;
  }
  if (xTaskCreate(uploadTask, "cloud-upload", 8192, nullptr, 1, nullptr) != pdPASS) {
    vQueueDelete(latestReading);
    latestReading = nullptr;
    Serial.println("# Could not start the cloud upload task.");
  }
#endif
}

void updateCloudSample(long raw) {
#if __has_include("tracker_config.h")
  if (latestReading == nullptr) return;
  const uint32_t now = millis();
  if (now - lastSampleAt >= MAX_SAMPLE_AGE_MS) clearCloudSamples();
  lastSampleAt = now;
  samples[nextSample] = raw;
  sampleTimes[nextSample] = now;
  nextSample = (nextSample + 1) % SAMPLE_COUNT;
  if (samplesCollected < SAMPLE_COUNT) ++samplesCollected;
  if (samplesCollected < SAMPLE_COUNT) return;

  Reading reading{};
  for (size_t i = 0; i < SAMPLE_COUNT; ++i) {
    reading.samples[i] = samples[(nextSample + i) % SAMPLE_COUNT];
  }
  reading.startedAt = sampleTimes[nextSample];
  reading.sampledAt = now;
  reading.valid = true;
  xQueueOverwrite(latestReading, &reading);
#endif
}

void clearCloudSamples() {
#if __has_include("tracker_config.h")
  if (latestReading == nullptr) return;
  samplesCollected = 0;
  const Reading invalid{};
  xQueueOverwrite(latestReading, &invalid);
#endif
}
