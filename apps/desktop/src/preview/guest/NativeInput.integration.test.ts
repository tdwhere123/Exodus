// @effect-diagnostics nodeBuiltinImport:off -- A disposable Electron process on a private Xvfb display verifies the native event boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { expect, it } from "vite-plus/test";

it.skipIf(!NodeFS.existsSync("/usr/bin/xvfb-run"))(
  "distinguishes debugger input from the native input boundary in an isolated Electron guest",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-native-input-"));
    try {
      const preload = NodePath.join(root, "preload.cjs");
      const main = NodePath.join(root, "main.cjs");
      await NodeFSP.writeFile(
        preload,
        `const {ipcRenderer}=require('electron');
        window.addEventListener('pointerdown',event=>ipcRenderer.send('input', {trusted:event.isTrusted}));
        window.addEventListener('keydown',event=>ipcRenderer.send('key', {trusted:event.isTrusted}));`,
      );
      await NodeFSP.writeFile(
        main,
        `const {app,BrowserWindow}=require('electron');
        app.setPath('userData', ${JSON.stringify(NodePath.join(root, "profile"))});
        const watchdog=setTimeout(()=>app.exit(2),15000);
        app.whenReady().then(async()=>{
          const window=new BrowserWindow({show:true,width:300,height:300,webPreferences:{preload:${JSON.stringify(preload)}}});
          const wc=window.webContents;
          const native=[];
          const nativeKeys=[];
          let injecting=false;
          wc.on('before-mouse-event',(_event,input)=>native.push({type:input.type,injecting}));
          wc.on('before-input-event',(_event,input)=>nativeKeys.push({type:input.type,injecting}));
          await wc.loadURL('data:text/html,<button style="width:200px;height:200px">test</button>');
          wc.debugger.attach('1.3');
          const observed=new Promise(resolve=>wc.ipc.once('input',(_event,input)=>resolve(input)));
          injecting=true;
          await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mousePressed',x:20,y:20,button:'left',clickCount:1});
          injecting=false;
          const report=await observed;
          await wc.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseReleased',x:20,y:20,button:'left',clickCount:1});
          const keyObserved=new Promise(resolve=>wc.ipc.once('key',(_event,input)=>resolve(input)));
          await wc.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65});
          const keyReport=await keyObserved;
          await wc.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65});
          const fromDebugger={report,native:[...native],nativeKeys:[...nativeKeys],keyReport};
          const localObserved=new Promise(resolve=>wc.ipc.once('input',resolve));
          wc.sendInputEvent({type:'mouseDown',x:20,y:20,button:'left',clickCount:1});
          await localObserved;
          const localKeyObserved=new Promise(resolve=>wc.ipc.once('key',resolve));
          injecting=true;wc.sendInputEvent({type:'keyDown',keyCode:'a'});injecting=false;
          await localKeyObserved;
          console.log('NATIVE_INPUT_REPORT '+JSON.stringify({...fromDebugger,nativeAfter:[...native],keysAfter:[...nativeKeys]}));
          clearTimeout(watchdog);window.destroy();app.quit();
        }).catch(error=>{console.error(error);app.exit(1)});`,
      );
      const electron = NodeModule.createRequire(import.meta.url)("electron") as string;
      const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
        "/usr/bin/xvfb-run",
        ["-a", electron, "--no-sandbox", "--disable-gpu", main],
        {
          cwd: root,
          env: {
            PATH: "/usr/bin:/bin",
            HOME: root,
            XDG_CONFIG_HOME: root,
            XDG_CACHE_HOME: root,
            XDG_RUNTIME_DIR: root,
            TMPDIR: root,
          },
          timeout: 20_000,
        },
      );
      const line = stdout.split("\n").find((line) => line.startsWith("NATIVE_INPUT_REPORT "));
      expect(line).toBeDefined();
      const result = JSON.parse(line!.slice("NATIVE_INPUT_REPORT ".length));
      expect(result.report.trusted).toBe(true);
      expect(result.native, stdout).toContainEqual({ type: "mouseDown", injecting: true });
      expect(result.keyReport.trusted).toBe(true);
      expect(result.nativeKeys, stdout).toEqual([]);
      expect(result.nativeAfter).toContainEqual({ type: "mouseDown", injecting: false });
      expect(result.keysAfter).toContainEqual({ type: "keyDown", injecting: true });
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);
