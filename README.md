# Weight Tracker

The ESP32 uploads HX711 samples over Wi-Fi. The Cloudflare Worker stores the filament box count, latest batch, and shared calibration in D1. The dashboard shows the box count first and keeps the measured weight available. Operators can change box settings and calibrate the scale using the calibration token. After flashing, the ESP32 needs only USB power and Wi-Fi.

[Network architecture diagram](weight-tracker-network.svg)

## Deploy the online tracker

### 1. Set up Cloudflare Workers and D1

With Node.js and npm installed, open a terminal at the repo root and run:

```powershell
Set-Location cloud
npx wrangler@4 login
npx wrangler@4 d1 create weight-tracker
```

Copy the resulting `database_id` into `cloud/wrangler.toml`. In Cloudflare's Workers & Pages dashboard, choose a `workers.dev` subdomain if prompted. Apply the schema and deploy:

```powershell
npx wrangler@4 d1 migrations apply weight-tracker --remote
npx wrangler@4 deploy
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npx wrangler@4 secret put DEVICE_TOKEN
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npx wrangler@4 secret put CALIBRATION_TOKEN
```

Paste each newly generated 64-character token at its matching prompt. Keep a copy of the device token for flashing and the separate calibration token for operators. Open the Worker URL followed by `/api/latest`. Before the first upload, `reading` should be `null`. Viewers can read the latest sample batch, weight, timestamp, and calibration. Changes require the calibration token, and uploads require the device token. [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

For an existing tracker that already uploads sample batches and supports online calibration, apply migration `0003_filament_inventory.sql` with the migration command above, deploy the updated Worker, and publish the dashboard. Reuse the existing D1 database, tokens, and ESP32 firmware.

### 2. Configure and flash the ESP32

1. From the repo root, copy `include/tracker_config.example.h` to `include/tracker_config.h`. Set the Wi-Fi credentials, set `UPLOAD_URL` to the Worker URL followed by `/api/readings`, and paste the Cloudflare device token into `DEVICE_TOKEN`. The local header is ignored by Git. Keep it and the compiled firmware private because they contain the upload token.
2. Connect the load cells and HX711 using the **Check hardware** section below. Build and flash using the commands in **Build and flash the ESP32**. You can flash while the scale is uncalibrated.
3. For UW–Madison UWNet, leave `WIFI_PASSWORD` empty and register the ESP32's Wi-Fi MAC address. With the serial monitor open, press **RESET** to see the `# Wi-Fi MAC` line. On campus the board needs DNS, outbound HTTPS to the Worker, and NTP for certificate validation. [UWNet browserless registration](https://kb.wisc.edu/ns/79140)
4. Look for `# Cloud upload OK (204)` in the serial monitor. The board uploads about every 10 seconds and skips uploads when sensor readings are invalid. Once uploads work, use a USB power adapter to run the ESP32 on its own.

### 3. Publish the dashboard on GitHub Pages

1. In the GitHub repository, go to **Settings → Pages** and select **GitHub Actions** as the source.
2. Under **Settings → Secrets and variables → Actions → Variables**, create `WEIGHT_TRACKER_API_URL` with the Worker origin, for example `https://weight-tracker.your-subdomain.workers.dev`. Use the base URL without `/api/latest` or `/api/readings`. This variable is public. The dashboard asks operators for `CALIBRATION_TOKEN` when they unlock scale settings in a browser tab.
3. Push the changes to the default branch. To redeploy after changing the variable, open **Actions → Deploy dashboard to GitHub Pages → Run workflow** and choose the default branch. [GitHub Pages publishing setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
### 4. Calibrate and verify from a browser

1. Open the deployed Pages URL, leave **ESP32 · Online** selected, and wait for raw counts. Enter `CALIBRATION_TOKEN` and select **Unlock scale settings**. Unlocking lasts until you reload or close that tab.
2. Empty the scale and select **Capture empty scale**. Then place a known mass on the scale, enter its grams, and select **Calibrate**. Keep the load steady through each capture. Each capture waits for a fresh batch of 20 samples and may take up to about 20 seconds.
3. After saving, confirm the displayed weight in kilograms with a different known mass. Use **Zero / Tare** with an empty platform to update the offset, or **Recalibrate** to redo both steps. Canceling a capture keeps the previous shared calibration. Changes apply to all viewers and survive a board restart.
4. Open the page on a phone using cellular data. Confirm the display updates, shows the last weight as stale when the board is unplugged, and resumes after power returns. The dashboard normally polls every 15 seconds while visible and marks readings older than 45 seconds as stale. One ESP32 makes up to about 8,640 Worker uploads per day. Dashboard reads also count toward the free quota. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

### 5. Start tracking filament boxes

1. With the online scale calibrated and the settings unlocked, leave the current boxes on the scale and let the weight settle. Enter the typical packed box weight in grams, the weight tolerance in grams, and the number of boxes currently on the scale. Select **Save box settings**. An empty scale starts at zero.
2. Add or remove boxes and let the load settle. The Worker looks for a weight change within the tolerance of a whole number of boxes and confirms it with two settled uploads. For example, with a 1,000 g box weight and an 80 g tolerance, a settled increase of 1,950 g counts as two boxes. With the usual upload and dashboard polling intervals, allow roughly 40 seconds for the display to catch up.
3. To correct inventory, leave the actual boxes on the scale, enter their count, and save again. This also sets a fresh reference load. Leave the count field blank when changing only the weight or tolerance. Check the count after moving the scale or using other objects to recalibrate it.

The total lives in Cloudflare D1 and updates while the dashboard is closed. The dashboard keeps the last saved count visible when the scale stops reporting. USB serial and simulation continue to show weight and calibration locally.

## USB setup and calibration

### 1. Check hardware

This project targets the **Seeed Studio XIAO ESP32-C6**, as configured in `platformio.ini`. If your ESP32 is another model, change the board configuration and sensor pins before uploading.

Disconnect power while changing wiring. The firmware uses channel A at gain 128:

| XIAO ESP32-C6 | HX711 |
| --- | --- |
| 3V3 | VCC (and digital VDD if your breakout has a separate VDD pin) |
| GND | GND |
| D0 | DT / DOUT |
| D1 | SCK / PD_SCK |

Use a breakout that supports 3.3 V operation; keep the ESP32's signal levels at 3.3 V. Check your particular breakout's power labels if they differ.

The four load cells must already form the appropriate bridge/combiner for your cell type, with its combined excitation wired to **E+ / E−** and signal to **A+ / A−**. Three-wire bathroom-scale sensors and four-wire full-bridge load cells require different combining arrangements: do not wire by color alone. See the [SparkFun four-sensor hookup guide](https://learn.sparkfun.com/tutorials/load-cell-amplifier-hx711-breakout-hookup-guide/hardware-hookup-) for three-wire sensor/combiner examples. The firmware reads one combined channel, not four independent cells; do not multiply grams by four.

Mount the platform so all load passes through the cells. Stay within the actual scale and cell ratings.

### 2. Build and flash the ESP32

Plug in the board with a **USB data cable**. In PowerShell, from this project folder:

```powershell
$pioExe = "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe"
& $pioExe device list
& $pioExe run -e seeed_xiao_esp32c6
& $pioExe run -e seeed_xiao_esp32c6 -t upload
```

PlatformIO auto-detects the upload port. If multiple ports are listed, identify the one that appears when you plug in the XIAO, then specify it (replace `COM5` with your actual port):

```powershell
& $pioExe run -e seeed_xiao_esp32c6 -t upload --upload-port COM5
```

Wait for upload success, then press **RESET** if the application does not start. If upload cannot connect, hold **BOOT**, press and release **RESET**, then release **BOOT** and retry upload. The COM port may change in bootloader mode; run `device list` again. See [Seeed's board guide](https://wiki.seeedstudio.com/xiao_esp32c6_getting_started/).

Close the dashboard's USB connection and any serial monitor before uploading. You can also build/upload from the matching environment in the VS Code PlatformIO project tasks. A build without `include/tracker_config.h` runs in USB mode.

If pioarduino fails while updating Python dependencies and the toolchain is already installed, set `$env:PLATFORMIO_OFFLINE = '1'` in the same PowerShell session and retry the build using the cached dependencies.

### 3. Optional serial smoke test

Before opening the dashboard USB connection:

```powershell
& $pioExe device monitor --port COM5 --baud 115200
```

Expect roughly five lines per second like:

```json
{"type":"reading","raw":123456}
```

Your numbers will differ. With nothing on the scale, a nonzero raw count is normal. Adding a weight should consistently change it; the direction may be positive or negative. `HX711 not ready` means check HX711 power, common ground, DT and SCK. Saturation means check bridge wiring and load. Press Ctrl+C to **close the monitor** before the browser connects.

### 4. Run and connect the local dashboard

From this project folder in PowerShell:

```powershell
python -m http.server 8765 --bind 127.0.0.1 --directory web
```

If `python` is unavailable, use the installed PlatformIO Python:

```powershell
& "$env:USERPROFILE\.platformio\penv\Scripts\python.exe" -m http.server 8765 --bind 127.0.0.1 --directory web
```

Open http://127.0.0.1:8765 in **desktop Chrome or Edge**. Keep the terminal running; Ctrl+C stops the server. No frontend package installation or build is required. Use the same browser and address to restore saved calibration. Web Serial requires a supported browser and a secure context; loopback localhost is supported ([Chrome Web Serial documentation](https://developer.chrome.com/docs/capabilities/serial/)).

Keep **ESP32 · USB serial** selected and click **Connect ESP32**. Choose your board's COM port in the browser chooser. Wait for the raw counts to update. If the port opens but no readings arrive, press RESET; if necessary disconnect and reconnect. If access is denied, close PlatformIO/Arduino serial monitors and other tabs using the board. If this app's embedded browser does not support serial, open the URL in desktop Chrome or Edge.

The simulator is hidden in USB mode; USB errors never substitute fake readings. After two seconds without valid data, the page clears live readings and cancels captures, retaining saved calibration. Reconnect after unplugging the USB cable.

### 5. Calibrate and test the real scale

1. Let the powered scale and raw counts settle. Remove all objects, keeping the platform itself in place. Click **Capture empty scale** and leave it untouched for 20 fresh readings (about four seconds).
2. Place a reference object with a known mass near the center. Wait for readings to settle, enter its actual mass in **Known weight (g)**, and click **Calibrate**. Leave the object untouched during capture. Use a known mass comfortably above sensor noise and within the scale's capacity.
3. Confirm the displayed weight in kilograms matches that mass. Then test a **different** known mass to check accuracy independently.
4. Remove the object: weight should return close to zero. If needed, use **Zero / Tare** with an empty platform. This captures a new offset without changing sensitivity.
5. Repeat loading/removing the test mass several times. Check the same mass near each corner. Large position-dependent changes usually indicate mechanical mounting, cell matching, or bridge wiring issues.
6. Unplug USB during a capture and confirm the displayed weight clears and the capture cancels. Reconnect, verify zero and test mass, and confirm the saved calibration still works.

Choose your required tolerance based on the scale's capacity and observed repeatability. The dashboard displays weight in increments of 0.01 kg (10 g). Test several masses over the intended range. Negative calibration factors are valid; the app handles either signal direction. Persistent drift, high noise, or readings that vary strongly by corner need hardware attention rather than repeated calibration.

**Recalibrate** starts a new attempt. Canceling or failing preserves the previous calibration. USB and simulation calibrations are saved separately in the browser. To change the shared calibration, use **ESP32 · Online**. Recalibrate when changing the load cells, wiring, gain, or scale assembly. Check zero on each reconnect. Clearing browser site data resets browser calibration. Blocked storage limits browser calibration to the current session. Switching sources retains calibration but cancels any incomplete attempt.

## Simulation without hardware

Select **Simulation** in the Source selector while disconnected, then:

1. Click **Empty scale** in the simulator, then **Capture empty scale**. Wait for 20 fresh samples (about four seconds).
2. Set **Object weight** in the simulator to `500` and click **Apply load**. Enter `500` under **Known weight**, then click **Calibrate** and wait for capture to finish.
3. Change the simulated load to `250` or `1000` grams. The total should follow within about one second as the five-sample average catches up.

The simulated sensor always uses an empty count of 100000, sensitivity of 100 counts per gram, and noise of ±8 counts. Calibration measures that response independently. Values are combined scale readings, not four separate cell readings. The simulator supports 0–10000 grams; this range does not describe the physical scale's capacity.

Calibration uses `counts_per_gram = (loaded_raw - empty_raw) / known_grams`, then `grams = (averaged_raw - tare_offset) / counts_per_gram`. The page averages the last five raw samples and displays kilograms to two decimal places. Calibration averages 20 new samples per step and rejects weight changes smaller than the larger of 20 counts or three estimated standard errors from the two captures. This helps reject indistinguishable loads; it is not a guarantee that a moving/drifting scale is stable.

Select **Simulation** while disconnected to use the virtual load controls. Only the Wi-Fi-enabled ESP32 sends readings to Cloudflare.

## Checks

With Node.js 24 or later:

```powershell
node --test web/*.test.mjs cloud/*.test.mjs
```

Tests cover USB framing, calibration, stream cleanup, source isolation, and capture cancellation. The cloud tests run the database migrations in SQLite and check authenticated uploads, shared calibration, and inventory setup, additions, removals, noise rejection, and duplicate uploads. Verify physical accuracy and campus connectivity with the deployment checks above.

## USB data format

Firmware sends UTF-8 newline-delimited JSON at 115200 baud. `{"type":"hello","protocol":1,"sensor":"hx711"}` is an optional startup line. Valid samples are `{"type":"reading","raw":123456}` with a signed integer strictly between the 24-bit saturation endpoints −8388608 and 8388607. Sensor errors use `{"type":"error","message":"..."}`. The dashboard ignores diagnostic logs and malformed lines. Sensor errors invalidate live readings and cancel captures. The ESP32 sends fresh counts every 200 ms.
