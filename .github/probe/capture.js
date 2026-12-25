// Temporary: captures the real screen with the notes window open and looks for its color.
const { _electron } = require('playwright');
const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
const root = process.cwd(); const out = path.join(root, 'probe-out'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  console.log(process.platform, os.release());
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-'));
  const app = await _electron.launch({ executablePath: require('electron'), args: [root, `--data-dir=${data}`] });
  const m = await app.firstWindow(); await wait(3000);
  await m.evaluate(() => localStorage.setItem('app-lock-offer-done', '1')); await m.reload(); await wait(3000);
  await m.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;inset:0;background:#00ff00;z-index:99999'; document.body.append(d); });
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: 0, y: 30, width: 1000, height: 700 }); w.show(); w.webContents.send('menu', 'toggle-notes'); });
  let n = null; for (let i = 0; i < 50 && !n; i++) { n = app.windows().find((w) => w !== m); await wait(100); }
  await wait(3000);
  console.log('footer:', await n.locator('.nw-hiding').textContent());
  await n.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;inset:0;background:#ff00ff;z-index:99999'; document.body.append(d); });
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => w.isAlwaysOnTop()).setBounds({ x: 200, y: 200, width: 500, height: 350 }); });
  await wait(1000);
  const count = (file) => app.evaluate(({ nativeImage }, f) => {
    const img = nativeImage.createFromPath(f); const b = img.toBitmap(); const c = { magenta: 0, green: 0, black: 0, total: b.length / 4 };
    for (let i = 0; i < b.length; i += 4) { const [B, G, R] = [b[i], b[i + 1], b[i + 2]]; if (R > 180 && B > 180 && G < 110) c.magenta++; else if (G > 180 && R < 150 && B < 110) c.green++; else if (R + G + B < 12) c.black++; }
    return { size: img.getSize(), magenta: (c.magenta / c.total).toFixed(4), green: (c.green / c.total).toFixed(4), black: (c.black / c.total).toFixed(4) };
  }, file);
  const shoot = async (name) => {
    const a = path.join(out, `${name}-chromium.png`);
    try {
      const b64 = await app.evaluate(async ({ desktopCapturer, screen }) => { const s = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: screen.getPrimaryDisplay().size }); return s[0].thumbnail.toPNG().toString('base64'); });
      fs.writeFileSync(a, Buffer.from(b64, 'base64')); console.log(name, 'desktopCapturer', JSON.stringify(await count(a)));
    } catch (e) { console.log(name, 'desktopCapturer failed', e.message); }
    const f = path.join(out, `${name}-os.png`);
    try {
      if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${f}')`]);
      else execFileSync('screencapture', ['-x', f]);
      console.log(name, 'system capture', JSON.stringify(await count(f)));
    } catch (e) { console.log(name, 'system capture failed', e.message); }
  };
  await shoot('protected');
  const again = async (fn) => { await app.evaluate(fn); await wait(1000); };
  await again(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => x.isAlwaysOnTop()); w.hide(); w.show(); });
  await shoot('after-hide-show');
  await again(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.isAlwaysOnTop()).setContentProtection(false));
  await shoot('control-unprotected');
  await app.close();
})().catch((e) => { console.error(e); process.exit(1); });
