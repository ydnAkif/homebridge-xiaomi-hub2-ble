# homebridge-xiaomi-hub2-ble

Homebridge plugin for Xiaomi Smart Home Hub 2 BLE temperature and humidity sensors via Xiaomi Cloud.

This repository includes a Homebridge Config UI X schema in `config.schema.json` and a GitHub Actions CI workflow that runs syntax checks and tests on every push and pull request.

## Quick Start

1. Get your Xiaomi Cloud credentials: `userId`, `ssecurity`, and `serviceToken`.
2. Find the DID value for each BLE sensor you want to expose.
3. Add the platform config to your Homebridge `config.json`.
4. In the project directory, run:

```bash
npm install
npm link
sudo npm link homebridge-xiaomi-hub2-ble
sudo hb-service restart
```

5. Check Homebridge logs and confirm that the sensors appear in HomeKit.

## State

Tested on Raspberry Pi + Homebridge and confirmed working.

## Requirements

- Node.js 18+
- Homebridge 1.6.0+
- Python 3.9+ (for Xiaomi token extraction)
- Python `venv` support
- `git` (to clone the token extractor repository)
- Xiaomi Cloud credentials:
  - userId
  - ssecurity
  - serviceToken
- Sensor DID values

## Installation

This is a local development / manual installation flow using `npm link`.

If you are running Homebridge manually, edit the Homebridge config file directly.
If you are using Homebridge UI, add the platform config from the UI config editor.

Common config file location:

```bash
~/.homebridge/config.json
```

If you use Homebridge Config UI X, this project also ships with a `config.schema.json` file so the platform can be configured from the UI.

In the project directory:

```bash
npm install
npm link
sudo npm link homebridge-xiaomi-hub2-ble
```

Restart the Homebridge service:

```bash
sudo hb-service restart
```

## Getting Xiaomi Cloud Credentials

You can retrieve them using `token_extractor.py`.

Direct download link:

- https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor/releases/download/v1.5.1/token_extractor.zip

Download and run it:

```bash
curl -L -o token_extractor.zip https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor/releases/download/v1.5.1/token_extractor.zip
unzip token_extractor.zip
cd token_extractor
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install --upgrade pip
python3 -m pip install -r requirements.txt
```

This keeps the Python dependencies isolated from your system Python installation.

Before running `python3 token_extractor.py`, edit `token_extractor.py` and add the following lines right below this block:

```python
if logged:
  print_if_interactive(f"{Fore.GREEN}Logged in.")
  print("USER_ID:", connector.userId)
  print("SSECURITY:", connector._ssecurity)
  print("SERVICE_TOKEN:", connector._serviceToken)
```

Then run:

```bash
python3 token_extractor.py
```

In the tested flow, `token_extractor.py` proceeds interactively step by step:

1. Enter your Xiaomi cloud username.
2. Enter your Xiaomi cloud password.
3. A browser window opens on localhost for the security verification step. Complete it and enter the requested security code back in the terminal.
4. Xiaomi then sends a 2FA code to your email. Enter that code in the terminal.
5. If authentication succeeds, continue through the prompts. When the script reaches the device selection / final prompt in your tested flow, leaving it blank returns the account and device information.
6. Because of the added `print(...)` lines, the script will also print `USER_ID`, `SSECURITY`, and `SERVICE_TOKEN`.

The `SERVICE_TOKEN` value is expected to be very long.

When you are done, you can leave the virtual environment with:

```bash
deactivate
```

Use these values in your Homebridge config.

## Getting Sensor DID Values

You need one unique `did` value for each sensor.

- Each sensor entry in the `sensors` array must use its own DID.
- Do not reuse the same DID for multiple sensors unless they are actually the same device.
- The DID must match the Xiaomi account and region you use in this plugin.

If your Xiaomi Cloud extraction workflow or other Xiaomi Cloud tools list device IDs, use those values as the `did` field in the Homebridge config.

## Homebridge config.json Example

Add the following platform block under `platforms`:

```json
{
  "platform": "XiaomiHub2BLE",
  "name": "Xiaomi Hub 2 BLE",
  "country": "tw",
  "userId": "YOURUSERID",
  "ssecurity": "YOURSSECURITY",
  "serviceToken": "YOURSERVICETOKEN",
  "pollInterval": 120,
  "sensors": [
    {
      "name": "Bedroom 1",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    },
    {
      "name": "Bedroom 2",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    },
    {
      "name": "Bedroom 3",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    },
    {
      "name": "Hallway",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    },
    {
      "name": "Livingroom",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    },
    {
      "name": "Kitchen",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    },
    {
      "name": "Bathroom",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    },
    {
      "name": "WC",
      "did": "YOURDEVICEID",
      "model": "miaomiaoce.sensor_ht.t2"
    }
  ]
}
```

The `model` field is optional. If omitted, the plugin uses `miaomiaoce.sensor_ht.t2` by default.

Optional advanced request settings:

- `requestTimeout`: Xiaomi Cloud request timeout in milliseconds. Default: `15000`, allowed range: `1000-60000`
- `requestRetries`: Number of retries for transient Xiaomi Cloud failures. Default: `2`, allowed range: `0-5`
- `retryDelay`: Initial retry delay in milliseconds. Default: `1000`, allowed range: `0-60000`

Adaptive polling settings:

- `adaptivePolling.enabled`: Enable motion-aware polling. Default: `false`
- `adaptivePolling.activePollInterval`: Fast polling when motion is active. Default: `15` (recommended `10-20`)
- `adaptivePolling.motionHoldSeconds`: Keep fast polling for this duration after motion. Default: `120`
- `adaptivePolling.motionKey`: Default Xiaomi motion key if not set per sensor
- `sensors[].motionKey`: Optional per-sensor motion key override
- `sensors[].motionDid`: Optional per-sensor DID used for motion detection

Behavior:

- Motion active: polls with fast interval (`10-20s`)
- Normal state: polls with base interval (`pollInterval`, default `120s`)

## Notes

- `pollInterval` minimum is 60 seconds. Recommended value is 120 seconds or higher.
- `country` may vary based on your Xiaomi account region (for example: `tw`, `de`, `us`, `cn`).
- Never share or commit credentials (`userId`, `ssecurity`, `serviceToken`) to your repository.

## Verifying It Works

After restarting Homebridge, you should see log lines similar to these:

- `Xiaomi Hub 2 BLE platform started`
- `Registered sensor: Bedroom 1`
- `Bedroom 1: 23.4°C / 48.1%`

If the plugin starts correctly and the sensors appear in HomeKit with temperature and humidity values, the setup is working.

Continuous integration is also enabled for this repository. Every push and pull request runs syntax checks and the automated test suite.

## Security Notes

- Never commit a real Homebridge `config.json` containing `userId`, `ssecurity`, or `serviceToken`.
- Never post terminal output that contains your Xiaomi Cloud credentials.
- Never commit downloaded token extraction files or temporary archives if they contain sensitive data.
- Rotate your Xiaomi credentials if you accidentally expose them publicly.
- `ssecurity` and `serviceToken` are masked as password fields in Config UI X.
- Cloud error and retry logs redact sensitive credential values.

## Troubleshooting

- Check Homebridge logs:

```bash
sudo journalctl -u homebridge -f
```

- Common issues:
  - Wrong `country` selection
  - Invalid or expired `serviceToken`
  - Incorrect `did` value
  - Network latency or temporary Xiaomi Cloud issues

## Stability safeguards

Expired or rejected Xiaomi sessions stop polling after one actionable error. Renew credentials with QR login and restart the BLE child bridge to resume. Authentication cannot be renewed without Xiaomi account authorization.

`staleAfterSeconds` defaults to 1800 (range 300–86400). Both HomeKit sensor services expose StatusFault until a fresh sensor report is available. Cloud history timestamps are property-change times: the latest temperature or humidity report indicates sensor activity, so an unchanged temperature does not alone make a sensor faulty. Values outside the supported ranges or malformed BLE payloads are rejected.

Repeated identical sensor failures log once until recovery. Entire-platform outages back off exponentially up to 15 minutes, or the configured polling interval if longer. Successful readings restore normal polling and clear faults. Shutdown prevents new timers and ignores in-flight results.


## Battery level (0.1.4-ydnakif.1)

Every configured temperature/humidity accessory now includes a HomeKit Battery service.
Xiaomi Cloud property `4106` is decoded as one unsigned hexadecimal byte: `64` = 100%,
`32` = 50%, `0a` = 10%. Values below 20% set HomeKit StatusLowBattery and log one warning
per low-battery episode. Values are supplied by the sensor, not a measured capacity or health estimate.
Apple Home chooses where to display the battery status; adding this service does not guarantee a push notification.

Battery queries run at most hourly (five-minute retry after a failed query), independently
of the normal temperature/humidity polling interval. Sensors typically report battery
about every 12 hours, so percentages may lag. Reports older than 48 hours, or missing
reports, return an unavailable battery characteristic rather than inventing 0% or 100%.
A failed battery query does not stop valid temperature/humidity updates; expired Xiaomi
credentials still stop all cloud polling until renewed. Battery data is retained in accessory
context across restarts. Existing accessory UUIDs, room assignments and HomeKit pairings are preserved.

No new configuration is required. Deploy and restart only this child bridge.

## Automatic session renewal (0.1.4-ydnakif.2)

Add the optional `passToken` from QR login next to `serviceToken`. When Xiaomi rejects the
session, the plugin renews it with `passToken`, retries the request once and stores the new
session in `xiaomi-hub2-ble-session.json` (mode 600) in the Homebridge storage directory.
The saved session is used only while `userId`, `serviceToken` and `passToken` in config.json are
unchanged; after a new QR login the config values win. Network errors during renewal are retried
on the next poll. If Xiaomi rejects the `passToken` itself, polling stops with the usual QR login message.
