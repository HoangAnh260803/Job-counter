# Data Annotation Assistant

<p align="center">
  <strong>Chrome Extension for Data Annotation Workflow</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Manifest-V3-blue?style=flat-square">
  <img src="https://img.shields.io/badge/Platform-Chrome%20%7C%20Edge-green?style=flat-square">
  <img src="https://img.shields.io/badge/Language-JavaScript-yellow?style=flat-square">
</p>

A lightweight browser extension designed to streamline data annotation workflows by integrating essential tools into a single interface.

## Features

- **Job Lookup** – Search Task IDs and track job statuses.
- **Batch Counter** – Retrieve and export batch statistics.
- **Job Claim** – Simplify job claiming and quantity management.
- **Video Checker** – Monitor vehicle speed, map limits, acceleration, and navigation data.
- **Distance Measurement** – Measure front and side distances in the 3D Viewer.
- **Annotation Handbook** – Quickly search annotation guidelines in Vietnamese and Chinese.
- **Floating Panel** – Access tools through a movable panel with customizable shortcuts.
- **CSV Export** – Export batch statistics for further analysis.

## Installation

1. Clone the repository:

   ```bash
   git clone https://github.com/HoangAnh260803/Job-counter.git
   ```

2. Open `chrome://extensions/` in Chrome or `edge://extensions/` in Edge.
3. Enable **Developer mode**.
4. Click **Load unpacked**.
5. Select the extracted `Job-counter` folder.

## Usage

1. Open the supported Data Annotation platform.
2. Sign in with your authorized account.
3. Reload the page if necessary.
4. Access the extension through the toolbar or floating panel.

**Requirements:**
- Google Chrome or Microsoft Edge (Manifest V3).
- Access to the internal Data Annotation platform.
- Internal network connectivity.

## Update

Pull the latest source code:

```bash
git pull origin main
```

Then open the browser's Extensions page, click **Reload**, and refresh the Data Annotation tab.

## Project Structure

```text
Job-counter/
├── core/       # Core logic and floating panel
├── handbook/   # Annotation guidelines
├── jobs/       # Job lookup and claiming
├── popup/      # Extension popup interface
├── tests/      # Tests
├── tools/      # Development utilities
├── video/      # Video checking and measurement
└── manifest.json
```

## Repository

[GitHub – HoangAnh260803/Job-counter](https://github.com/HoangAnh260803/Job-counter)

---

<p align="center">
  <sub>Built to make data annotation workflows simpler and more efficient.</sub>
</p>
