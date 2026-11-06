#include <Arduino.h>
#include <HX711.h>

// ---- Wiring (XIAO ESP32C6 -> HX711) ----------------------------------------
//   3V3 -> VCC   (HX711 runs fine at 3.3V; keeps DT logic level safe for the C6)
//   GND -> GND
//   D0  -> DT  (DOUT)
//   D1  -> SCK (PD_SCK)
// -----------------------------------------------------------------------------
constexpr uint8_t HX711_DT_PIN  = D0;
constexpr uint8_t HX711_SCK_PIN = D1;

// Set after calibrating: place a known weight, then
//   scale = (raw_reading - offset) / known_weight
// Until then readings are in arbitrary "raw units".
constexpr float CALIBRATION_FACTOR = 1.0f;

constexpr uint32_t PRINT_INTERVAL_MS = 200;
constexpr uint8_t  SAMPLES_PER_READ  = 5;  // averaged per printed value

HX711 scale;

void setup() {
  
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(115200);
  
  // Serial.begin(115200);
  // uint32_t start = millis();
  // while (!Serial && millis() - start < 3000) {}  // wait briefly for USB CDC

  // scale.begin(HX711_DT_PIN, HX711_SCK_PIN);

  // Serial.println("Waiting for HX711...");
  // while (!scale.wait_ready_timeout(1000)) {
  //   Serial.println("HX711 not found - check wiring");
  // }

  // scale.set_scale(CALIBRATION_FACTOR);
  // Serial.println("Taring - keep the scale empty...");
  // scale.tare(20);  // average 20 readings as the zero offset
  // Serial.println("Ready.");
}

void loop() {

  digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
  Serial.println("blink");
  delay(500);

  // static uint32_t last = 0;
  // if (millis() - last < PRINT_INTERVAL_MS) return;
  // last = millis();

  // if (!scale.is_ready()) {
  //   Serial.println("HX711 not ready");
  //   return;
  // }

  // long  raw   = scale.read_average(SAMPLES_PER_READ);
  // float units = scale.get_units(SAMPLES_PER_READ);

  // Serial.printf("raw=%ld  units=%.2f\n", raw, units);
}
