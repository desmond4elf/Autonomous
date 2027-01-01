import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { VitePlugin } from '@electron-forge/plugin-vite';

// Artifact names carry the version (and the CPU for the DMG, so the arm64 and x64 builds never collide).
const version: string = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;

const pkg = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')) as { version: string };

const config: ForgeConfig = {
  packagerConfig: {
    // Shown in the exe's Properties > Details tab on Windows (and the app bundle info on macOS).
    appVersion: pkg.version,
    buildVersion: pkg.version,
    appCopyright: `Copyright © ${new Date().getFullYear()} MeshRuby`,
    win32metadata: {
      CompanyName: 'MeshRuby',
      FileDescription: 'Autonomous',
      ProductName: 'Autonomous',
      InternalName: 'Autonomous',
      OriginalFilename: 'Autonomous.exe',
    },
    // Native .node binaries can't be loaded from inside the asar archive.
    asar: { unpack: '**/*.node' },
    name: 'Autonomous',
    // Electron Packager picks assets/icon.ico on Windows, .icns on macOS and .png on Linux.
    icon: './assets/icon',
    executableName: 'Autonomous',
    // macOS privacy prompts for computer use. Accessibility is granted by the user in System Settings
    // and has no usage-description key of its own.
    extendInfo: {
      NSAppleEventsUsageDescription: 'Autonomous uses System Events to read and control other apps when Computer use is turned on.',
      NSScreenCaptureUsageDescription: 'Autonomous reads the screen when Computer use is turned on.',
    },
    extraResource: [
      './electron/win-input.ps1',
      './electron/win-uia.ps1',
      './electron/mac-input.js',
      './electron/mac-uia.js',
      './electron/linux-input.py',
      './electron/linux-uia.py', './src/assets/icon-256.png', './drizzle'],
    // The Vite plugin normally ships only .vite/. better-sqlite3 is external
    // (see vite.main.config.ts), so ship it too. Its prebuilt N-API binary
    // (prebuilds/<platform>-<arch>.node) works in Electron without a rebuild.
    ignore: (file: string) => {
      if (!file) return false;
      if (file.startsWith('/.vite') || file === '/package.json') return false;
      if (file === '/node_modules') return false;
      if (file === '/node_modules/better-sqlite3' || file.startsWith('/node_modules/better-sqlite3/')) {
        return /^\/node_modules\/better-sqlite3\/(deps|src|build|docs|benchmark|test)(\/|$)/.test(file);
      }
      return true;
    },
  },
  // better-sqlite3 ships N-API prebuilds; skip node-gyp (no Visual Studio needed).
  rebuildConfig: { onlyModules: [] },
  hooks: {
    // CI signs the app before any maker creates the DMG or ZIP.
    postPackage: async (_config, result) => {
      if (result.platform !== 'darwin' || process.platform !== 'darwin' || !process.env.AUTONOMOUS_MAC_SIGNING) return;
      for (const output of result.outputPaths) {
        execFileSync('/bin/bash', [path.join(__dirname, 'scripts', 'mac-sign.sh'), 'app', path.join(output, 'Autonomous.app')], {
          stdio: 'inherit',
          env: process.env,
        });
      }
    },
    // Ship only the better-sqlite3 prebuild for the target OS/CPU (e.g. linux-x64 + linuxmusl-x64).
    // Smaller app, and rpm's strip step fails on binaries for a foreign CPU (linux-arm64 on x64).
    packageAfterPrune: async (_config, buildPath, _electronVersion, platform, arch) => {
      const dir = path.join(buildPath, 'node_modules', 'better-sqlite3', 'prebuilds');
      let files: string[] = [];
      try {
        files = readdirSync(dir);
      } catch {
        return;
      }
      for (const file of files) {
        const keep = file.startsWith(platform) && file.endsWith(`-${arch}.node`);
        if (!keep) rmSync(path.join(dir, file), { force: true });
      }
    },
  },
  makers: [
    new MakerSquirrel({
      setupIcon: './assets/icon.ico',
      authors: 'MeshRuby',
      description: 'Autonomous desktop agent',
      setupExe: 'Autonomous-Windows-Squirrel-Setup.exe',
    }),
    new MakerZIP({}, ['darwin', 'linux']),
    new MakerDMG({ icon: './assets/icon.icns', name: `Autonomous-macOS-${process.arch}` }),
    new MakerDeb({
      bin: 'Autonomous',
      maintainer: 'MeshRuby',
      homepage: 'https://github.com/desmond4elf/Autonomous',
      icon: './assets/icon.png',
      categories: ['Utility'],
    }),
    new MakerRpm({
      bin: 'Autonomous',
      license: 'MIT',
      homepage: 'https://github.com/desmond4elf/Autonomous',
      icon: './assets/icon.png',
      categories: ['Utility'],
    }),
  ],
  plugins: [
    new VitePlugin({
      build: [
        {
          entry: 'electron/main.ts',
          config: 'vite.main.config.ts',
          target: 'main',
        },
        {
          entry: 'electron/preload.ts',
          config: 'vite.preload.config.ts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
        {
          name: 'splash_window',
          config: 'vite.splash.config.ts',
        },
      ],
      hotRestart: true,
    }),
  ],
};

export default config;
