// Runs after `npx cap add android`. Adds the Share sheet entry, the launcher icon and a per-build version,
// and keeps the target SDK at 34 so Android 15 does not force edge-to-edge drawing under the tab bar.
const fs = require('fs'), path = require('path'), sharp = require('sharp');
const root = path.join(__dirname, 'android'), app = path.join(root, 'app', 'src', 'main');
const APP_ID = 'dev.m4roon3d.annotated';
function edit(file, fn) { const before = fs.readFileSync(file, 'utf8'), after = fn(before); if (after === before) throw new Error('Patch did nothing: ' + file); fs.writeFileSync(file, after); }

// 1. Share sheet: text and links shared to annotated.
edit(path.join(app, 'AndroidManifest.xml'), (s) => s.replace(/(<activity[\s\S]*?<intent-filter>[\s\S]*?<\/intent-filter>)/, `$1
            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="text/plain" />
            </intent-filter>`));

// 2. Pass the shared text to the page the same way the web app's share target does (?share_title, ?share_text).
const javaDir = path.join(app, 'java', ...APP_ID.split('.'));
fs.mkdirSync(javaDir, { recursive: true });
fs.writeFileSync(path.join(javaDir, 'MainActivity.java'), `package ${APP_ID};

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        handleShare(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShare(intent);
    }

    private void handleShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (text == null && title == null) return;
        if (text != null && text.length() > 100000) text = text.substring(0, 100000);
        Uri.Builder u = Uri.parse("https://m4roon3d.github.io/index.html").buildUpon();
        if (title != null) u.appendQueryParameter("share_title", title);
        if (text != null) u.appendQueryParameter("share_text", text);
        final String url = u.build().toString();
        intent.setAction(Intent.ACTION_MAIN);
        getBridge().getWebView().post(new Runnable() {
            @Override public void run() { getBridge().getWebView().loadUrl(url); }
        });
    }
}
`);

// 3. Version: every build gets a higher versionCode so a new APK installs over the old one.
const run = Number(process.env.GITHUB_RUN_NUMBER || 1);
edit(path.join(root, 'app', 'build.gradle'), (s) => s.replace(/versionCode \d+/, `versionCode ${run}`).replace(/versionName "[^"]*"/, `versionName "1.0.${run}"`));
// Sign with the committed keystore explicitly, so every build has the same certificate and installs over the last one.
const ks = path.join(__dirname, 'annotated-debug.keystore').replace(/\\/g, '/');
edit(path.join(root, 'app', 'build.gradle'), (s) => s.replace(/\n(\s*)buildTypes \{/, `\n$1signingConfigs {\n$1    debug {\n$1        storeFile file('${ks}')\n$1        storePassword 'android'\n$1        keyAlias 'androiddebugkey'\n$1        keyPassword 'android'\n$1    }\n$1}\n$1buildTypes {`));
edit(path.join(root, 'variables.gradle'), (s) => s.replace(/targetSdkVersion = \d+/, 'targetSdkVersion = 34'));

// 4. Launcher icon from the maskable logo, on the ink background.
fs.writeFileSync(path.join(app, 'res', 'values', 'ic_launcher_background.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1B2430</color>\n</resources>\n');
const mask = path.join(__dirname, '..', 'assets', 'logo', 'app-icon-maskable-512.png');
const dens = { mdpi: [48, 108], hdpi: [72, 162], xhdpi: [96, 216], xxhdpi: [144, 324], xxxhdpi: [192, 432] };
(async () => {
  for (const [d, [legacy, fg]] of Object.entries(dens)) {
    const dir = path.join(app, 'res', 'mipmap-' + d);
    fs.mkdirSync(dir, { recursive: true });
    const inner = Math.round(fg * 0.8);
    const icon = await sharp(mask).resize(inner, inner).toBuffer();
    await sharp({ create: { width: fg, height: fg, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: icon, gravity: 'centre' }]).png().toFile(path.join(dir, 'ic_launcher_foreground.png'));
    const sq = await sharp(mask).resize(legacy, legacy).png().toBuffer();
    fs.writeFileSync(path.join(dir, 'ic_launcher.png'), sq);
    const round = Buffer.from(`<svg width="${legacy}" height="${legacy}"><circle cx="${legacy / 2}" cy="${legacy / 2}" r="${legacy / 2}"/></svg>`);
    await sharp(sq).composite([{ input: round, blend: 'dest-in' }]).png().toFile(path.join(dir, 'ic_launcher_round.png'));
  }
  console.log('Android project patched (version 1.0.' + run + ').');
})().catch((e) => { console.error(e); process.exit(1); });
