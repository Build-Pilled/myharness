// Rasterize only the local icon generator's SVGs with the locked Electron.
const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const manifest = process.argv.at(-1);
app.setPath("userData", join(dirname(manifest), "profile"));
app.setPath("sessionData", join(dirname(manifest), "session"));
app.disableHardwareAcceleration();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.exit(1));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false,
  } });
  try {
    await win.loadURL("data:text/html,<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; img-src data:\"><canvas></canvas>");
    for (const { svg, dest } of JSON.parse(readFileSync(manifest, "utf8"))) {
      const data = await win.webContents.executeJavaScript(`(async () => {
        const image = new Image();
        image.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}';
        await image.decode();
        const canvas = document.querySelector('canvas');
        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas.toDataURL('image/png').split(',')[1];
      })()`);
      writeFileSync(dest, Buffer.from(data, "base64"));
    }
  } finally { win.destroy(); }
}).then(() => app.quit(), (error) => { console.error(error); app.exit(1); });
