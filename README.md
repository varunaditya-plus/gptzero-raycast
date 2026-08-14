# GPTZero

Scan text with GPTZero to detect AI-generated writing.

You need a GPTZero account at [app.gptzero.me](https://app.gptzero.me).

## Sign in

1. Open https://app.gptzero.me and sign in
2. Right-click → Inspect
3. Open the Application tab (Storage on Firefox)
4. Open Local Storage → `https://app.gptzero.me`
5. Copy the value of `sb-lydqhgdzhvsqlcobdfxi-auth-token`
6. Paste it into **Session JSON** into the extension's onboarding or extension settings

## Usage

Run **Scan for AI Detection**. Selected text is filled in when available; otherwise paste at least 250 characters and submit.

The extension uses Advanced Scan when your account still has quota, then falls back to Basic Scan.
