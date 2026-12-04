#include <Arduino.h>
#include <HX711.h>
#include "cloud_upload.h"

// ---- Wiring (XIAO ESP32C6 -> HX711) ----------------------------------------
//   3V3 -> VCC   (HX711 runs fine at 3.3V; keeps DT logic level safe for the C6)
//   GND -> GND
//   D0  -> DT  (DOUT)
//   D1  -> SCK (PD_SCK)
// -----------------------------------------------------------------------------
constexpr uint8_t HX711_DT_PIN  = D0;
constexpr uint8_t HX711_SCK_PIN = D1;

constexpr uint32_t PRINT_INTERVAL_MS = 200;
HX711 scale;

void setup() {
  Serial.begin(115200);
  uint32_t start = millis();
  while (!Serial && millis() - start < 3000) {}  // wait briefly for USB CDC
  scale.begin(HX711_DT_PIN, HX711_SCK_PIN);
  // Keep the saved tare at boot because an object may already be on the scale.
  Serial.println("{\"type\":\"hello\",\"protocol\":1,\"sensor\":\"hx711\"}");
  startCloudUpload();
}

void loop() {
  static uint32_t last = 0;
  if (millis() - last < PRINT_INTERVAL_MS) {
    delay(1);
    return;
  }
  last = millis();

  if (!scale.is_ready()) {
    clearCloudSamples();
    Serial.println("{\"type\":\"error\",\"message\":\"HX711 not ready. Check power, DT and SCK wiring.\"}");
    return;
  }

  const long raw = scale.read();  // one fresh conversion; browser averages five
  if (raw <= -8388608L || raw >= 8388607L) {
    clearCloudSamples();
    Serial.println("{\"type\":\"error\",\"message\":\"HX711 saturated. Check load-cell bridge wiring and capacity.\"}");
    return;
  }
  Serial.printf("{\"type\":\"reading\",\"raw\":%ld}\n", raw);
  updateCloudSample(raw);
}
