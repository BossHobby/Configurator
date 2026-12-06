import { app, shell, BrowserWindow, ipcMain } from "electron";
import { join } from "path";
import { electronApp, optimizer, is } from "@electron-toolkit/utils";

import icon from "../icon.png?asset";
import { startToolHost, stopToolHost } from "./tool-host";

const USB_DEVICE_FILTER = [
  { vendorId: 0x0483, productId: 0xdf11 },
  { vendorId: 0x2e3c, productId: 0xdf11 },
  // CDC ports, opened over WebUSB on macOS
  { vendorId: 0x0483, productId: 0x5740 },
  { vendorId: 0x2e3c, productId: 0x5740 },
];

function createWindow(): void {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === "linux" ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.mjs"),
      sandbox: false,
    },
  });

  mainWindow.on("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url);
    return { action: "deny" };
  });

  // The session is shared by every window, so these handlers must be removed
  // when the window closes. On macOS the app outlives its window and a new one
  // is created on activate; a stale handler would send to a destroyed window.
  const session = mainWindow.webContents.session;

  const onSelectSerialPort = (
    event: Electron.Event,
    portList: Electron.SerialPort[],
    _webContents: Electron.WebContents,
    callback: (portId: string) => void,
  ) => {
    event.preventDefault();
    mainWindow.webContents.send("select-serial", portList);
    ipcMain.removeAllListeners("serial");
    ipcMain.once("serial", (_event, port) => {
      callback(port ? port : "");
    });
  };

  const onSelectUsbDevice = (
    event: Electron.Event,
    details: Electron.SelectUsbDeviceDetails,
    callback: (deviceId?: string) => void,
  ) => {
    event.preventDefault();

    const devices = details.deviceList.filter((d) => {
      return USB_DEVICE_FILTER.some(
        (f) => f.vendorId == d.vendorId && f.productId == d.productId,
      );
    });

    mainWindow.webContents.send("select-usb-device", devices);
    ipcMain.removeAllListeners("usb-device");
    ipcMain.once("usb-device", (_event, dev) => {
      if (dev) {
        callback(dev);
      } else {
        callback();
      }
    });
  };

  session.on("select-serial-port", onSelectSerialPort);
  session.on("select-usb-device", onSelectUsbDevice);

  // Fires again for every device found until the callback is called.
  let bluetoothCallback: ((deviceId: string) => void) | undefined;
  mainWindow.webContents.on(
    "select-bluetooth-device",
    (event, devices, callback) => {
      event.preventDefault();
      bluetoothCallback = callback;
      mainWindow.webContents.send(
        "bluetooth-devices",
        devices.map(({ deviceId, deviceName }) => ({ deviceId, deviceName })),
      );
    },
  );
  const onBluetoothDevice = (
    _event: Electron.IpcMainEvent,
    deviceId: string,
  ) => {
    bluetoothCallback?.(deviceId);
    bluetoothCallback = undefined;
  };
  ipcMain.on("bluetooth-device", onBluetoothDevice);

  // The window turns AI access on and off; its setting survives restarts.
  const onToolHost = (_event: Electron.IpcMainEvent, enabled: boolean) => {
    if (enabled) startToolHost(mainWindow);
    else stopToolHost();
  };
  ipcMain.on("tool-host", onToolHost);

  mainWindow.on("closed", () => {
    session.removeListener("select-serial-port", onSelectSerialPort);
    session.removeListener("select-usb-device", onSelectUsbDevice);
    ipcMain.removeListener("bluetooth-device", onBluetoothDevice);
    ipcMain.removeListener("tool-host", onToolHost);
    stopToolHost();
    ipcMain.removeAllListeners("serial");
    ipcMain.removeAllListeners("usb-device");
  });

  // The OSD logo upload opens files.
  const ALLOWED_PERMISSIONS = ["serial", "usb", "fileSystem"];
  mainWindow.webContents.session.setPermissionCheckHandler(
    (webContents, permission) => ALLOWED_PERMISSIONS.includes(permission),
  );

  mainWindow.webContents.session.setDevicePermissionHandler((details) => {
    if (details.deviceType === "serial" || details.deviceType === "usb") {
      return true;
    }

    return false;
  });

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
    mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

// Keep the data directory from before the productName rename.
app.setPath("userData", join(app.getPath("appData"), "quic-config"));

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId("com.electron");

  // Default open or close DevTools by F12 in development
  // and ignore CommandOrControl + R in production.
  // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
  app.on("browser-window-created", (_, window) => {
    optimizer.watchWindowShortcuts(window);
  });

  createWindow();

  app.on("activate", function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on("will-quit", () => stopToolHost());

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// In this file you can include the rest of your app"s specific main process
// code. You can also put them in separate files and require them here.
