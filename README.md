# Authrix

Authrix is a local attendance station that uses face recognition and fingerprint identification. A teacher uses a browser dashboard to enroll students, run class sessions, and download attendance reports. The Raspberry Pi performs recognition and stores records locally. After setup, the station can run without internet access or a cloud account.

**A student is marked present only when both checks identify the same enrolled student on the active session roster and that student has yet to be marked in that session.**

## What Authrix does

- **Attendance Station** starts and closes class sessions, runs single or continuous scans, and shows live prompts, outcomes, and the session register. **Test Devices** checks the station without recording attendance.
- **Student Registry** registers students, enrolls both biometrics, and shows whether saved face samples and fingerprint mappings are available. Close the session before changing a roster or enrollment.
- **Session Reports** downloads the complete session roster as Excel or CSV. Unmarked students appear as **Pending** while the session is open and **Absent** once it closes.
- **Subject Attendance** shows each student's present count, eligible session count, and percentage for a selected class and subject. It uses closed sessions only and counts a session for a student only if they were on its saved roster. The dashboard highlights results below 75% and shows **No eligible sessions** for students with a zero denominator.
- **Activity Log** shows recent verification attempts, including rejections such as identity mismatch and duplicate attendance.

## Operating modes

| Profile | Face input | Fingerprint input | Feedback | Data directory |
| --- | --- | --- | --- | --- |
| `config/simulation.toml` | Simulated | Simulated | Dashboard | `data/simulation/` |
| `config/laptop.toml` | Laptop webcam via OpenCV | Simulated | Dashboard | `data/laptop/` |
| `config/raspberry_pi.toml` | Pi camera via Picamera2 | R307-family UART reader | Dashboard and optional 16×2 I²C LCD | `data/raspberry_pi/` |

The laptop and Pi profiles use the same offline **YuNet** face detector and **SFace** recognizer. Each profile has its own database, teacher credentials, and enrollment data. Reports include the operating mode. The Pi profile rejects simulated identities and refuses to open a test-mode database.

## Run the simulation

On Windows, install Python 3.12, then run these commands from the project root in PowerShell. The laptop dependencies support Python 3.11–3.13. If `.venv` already exists, use its interpreter and skip the environment creation command.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-laptop.txt
.\.venv\Scripts\python.exe -m attendance --config config/simulation.toml init --demo
.\.venv\Scripts\python.exe -m attendance --config config/simulation.toml serve
```

1. Set a teacher password of at least 12 characters during initialization, then sign in at [http://127.0.0.1:8765](http://127.0.0.1:8765).
2. Select class `ECE-A`, enter a subject, and select **Start Session**. Demo Student One and Demo Student Two are already enrolled in the simulation.
3. Select the same demo student for both inputs and select **Scan Once**. The student's row changes to **Present**. Repeat that scan to see a duplicate rejection, then select different students to test an identity mismatch.
4. Select **Close Session**, download an Excel or CSV register from **Session Reports**, and inspect the class and subject in **Subject Attendance**.

On Linux or macOS, create the environment with `python3 -m venv .venv` and use `.venv/bin/python` in place of the Windows interpreter path.

## Test with a laptop webcam

Stop the simulation server before switching profiles. Install the two public OpenCV Zoo models once, then initialize and start the laptop profile.

```powershell
.\.venv\Scripts\python.exe -m attendance --config config/laptop.toml setup-face-models
.\.venv\Scripts\python.exe -m attendance --config config/laptop.toml init
.\.venv\Scripts\python.exe -m attendance --config config/laptop.toml serve
```

Register a student, select **Enroll Face**, and use the webcam on the computer running Authrix. Select **Enroll Fingerprint** to create that student's simulated fingerprint mapping. Start a session and scan with the matching simulated finger selected. Model setup downloads about 39 MB and verifies both SHA-256 checksums. See the [laptop testing guide](docs/LAPTOP_TESTING.md) and [model sources and licenses](models/README.md).

## Deploy on Raspberry Pi

The documented Group G20 build uses a **Raspberry Pi 5**, a CSI Pi camera, an **R307S** fingerprint module over TTL UART, and a **16×2 I²C LCD** connected through a BSS138 level shifter. The software also supports Pi 4. The display is optional and the dashboard continues to show prompts if it is disabled or unavailable. Verify each module's labels and voltage requirements before wiring. Follow the [Raspberry Pi setup, pin map, and acceptance checklist](docs/RASPBERRY_PI_SETUP.md).

On 64-bit Raspberry Pi OS, install the OS packages and configure the camera, UART, and optional I²C display as described in the setup guide. Set `[fingerprint].port` to the UART device serving the header. For a Pi 5 using GPIO14 and GPIO15, the `uart0-pi5` overlay normally exposes `/dev/ttyAMA0`. Confirm the device on your Pi.

```bash
bash scripts/setup_pi.sh
.venv/bin/python -m attendance --config config/raspberry_pi.toml init
.venv/bin/python -m attendance --config config/raspberry_pi.toml serve
```

Re-enroll students with the station's camera and physical fingerprint reader. The default server listens at `127.0.0.1:8765` on the Pi. To use a teacher's phone or laptop on trusted Wi-Fi, start the server with `serve --host 0.0.0.0` and open the Pi's LAN address on port 8765. For startup at boot, see the [systemd service example](deploy/attendance.service.example).

## Data and maintenance

| Data | Location |
| --- | --- |
| Students, sensor-slot mappings, sessions, roster snapshots, attendance, and attempts | `attendance.sqlite3` in the configured profile directory |
| Saved face crops | `faces/<student ID>.npz` in the profile directory |
| Teacher password hash and login secret | `credentials.json` in the profile directory |
| Fingerprint templates | Fingerprint reader's onboard storage |

The application rebuilds face features from saved crops on startup, including compatible older grayscale archives. Fingerprint replacement uses a spare sensor slot and keeps the prior template until the new mapping succeeds. A cleanup warning means the retired template can remain linked until deletion succeeds. See [architecture and recovery behavior](docs/ARCHITECTURE.md#data-and-maintenance).

Stop the server before running `backup DESTINATION` or `init --reset-password` with your profile. Choose a new backup directory outside the profile. The backup includes SQLite, face archives, and credentials. Replacing the fingerprint reader requires physical re-enrollment because its templates live on the module.

## Verification and limits

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
.\.venv\Scripts\python.exe -m attendance --config config/laptop.toml doctor
```

The current suite passed **91 automated tests** on 7 December 2026. `doctor` checks dependencies and exercises both face models without opening the camera. The project includes separate component diagnostics and a Pi acceptance checklist. See the [verification record](docs/VERIFICATION.md) and [software architecture](docs/ARCHITECTURE.md).

Authrix is a supervised classroom prototype. It has no face-liveness check and no measured classroom error rate or scan-time distribution. Obtain consent before enrolling students, restrict access to the local machine and backups, and use a trusted local network. The database and face archives are unencrypted.
