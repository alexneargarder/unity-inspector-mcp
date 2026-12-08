import { NO_LISTENER_PORT, NO_OP_LAUNCH_CMD } from './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'child_process';
import { existsSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

import { conditionalProcReader, fakeProcReader } from './support/fake-proc.js';
import { reply, startStubServer } from './support/stub-server.js';
import { cancelAtEnd, until } from './support/until.js';

const { configureLaunchTiming, handleToolCall, setLaunchResolver, unityClient } = await import('../index.js');
const { LINUX_GAME_COMM, composeExtraLaunchArgs, lastSpawnOptions, resolveLaunchCommand, setCommandSpawner, setProcReader, wineserverHoldsPrefix } = await import('../lib/game-process.js');
const { LAUNCH_REFUSED, parseRegQuery, preflightSteamLaunch, prepareSteamLaunch, r2modmanProfileRoots, realFlatpakDataRoot, realOnPath, realProfilesRoot, resolveSteamLaunch, withWinhttpOverride, withdrawWrapperArgs } = await import('../lib/steam-launch.js');
const { COMMAND_CANCELED, FLATPAK_STEAM_ROOT, SNAP_STEAM_ROOT, findSteamGame, steamRoots } = await import('../lib/unity-client.js');

const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'steam-launch-')));
test.after(() => fs.rm(scratch, { recursive: true, force: true }));

let counter = 0;

async function write(file, text = '') {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

async function fixture({ profile = 'Default', doorstop = '4.4.1', gameFiles = {}, root = `home-${++counter}`, flatpakProfile = null } = {}) {
  const home = path.join(scratch, root);
  const profiles = path.join(home, 'profiles');
  const steamapps = path.join(home, 'library/steamapps');
  const gamePath = path.join(steamapps, 'common/Broforce');
  await fs.mkdir(gamePath, { recursive: true });
  await fs.mkdir(profiles, { recursive: true });
  for (const [name, text] of Object.entries(gameFiles)) await write(path.join(gamePath, name), text);
  const profileDir = path.join(profiles, profile ?? 'unused');
  const preloader = path.join(profileDir, 'UMM/Core/UnityModManager.dll');
  if (profile !== null) {
    await write(preloader);
    if (doorstop !== null) await write(path.join(profileDir, '.doorstop_version'), `${doorstop}\n`);
  }
  const flatpakRoot = path.join(home, 'flatpak/r2modmanPlus-local/Broforce');
  const flatpakProfileDir = path.join(flatpakRoot, 'profiles', flatpakProfile ?? 'unused');
  const flatpakPreloader = path.join(flatpakProfileDir, 'UMM/Core/UnityModManager.dll');
  if (flatpakProfile !== null) {
    await write(flatpakPreloader);
    if (doorstop !== null) await write(path.join(flatpakProfileDir, '.doorstop_version'), `${doorstop}\n`);
  }
  return {
    home, profiles, steamapps, gamePath, profileDir, preloader, flatpakRoot, flatpakProfileDir, flatpakPreloader,
    lookups: {
      onPath: async (name) => name === 'steam',
      steamRoots: () => [],
      registry: async (key) => (key.startsWith('HKLM') ? 'C:/Steam' : null),
      findSteamGame: async () => ({ gamePath, protonPrefix: null, steamapps }),
      profilesRoot: () => profiles,
      flatpakDataRoot: () => flatpakRoot,
    },
  };
}

const resolve = (requested, { env = {}, platform = 'linux', lookups }) =>
  resolveLaunchCommand(requested, env, platform, null, lookups);

const applaunchArgs = (launch) => launch.args.slice(launch.args.indexOf('274190') + 1);

test('Windows: the modded launch carries the profile through Doorstop 4 or 3, then launchArgs', async () => {
  const v4 = await fixture();
  const launch = await resolve({ extraArgs: ['-popupwindow'] }, { platform: 'win32', lookups: v4.lookups });

  assert.equal(launch.source, 'steam-applaunch');
  assert.equal(launch.command, path.join('C:/Steam', 'steam.exe'));
  assert.deepEqual(launch.args, [
    '-applaunch', '274190', '--doorstop-enabled', 'true', '--doorstop-target-assembly', v4.preloader, '-popupwindow',
  ]);
  assert.equal(launch.vanilla, false);
  assert.deepEqual(launch.ignoredArgs, []);
  assert.equal(launch.waitsOnExit, false);
  assert.equal(launch.prepare, null, 'Windows has no prefix or scripts to prepare');

  const v3 = await fixture({ doorstop: '3.4.0' });
  assert.deepEqual(applaunchArgs(await resolve({}, { platform: 'win32', lookups: v3.lookups })), [
    '--doorstop-enable', 'true', '--doorstop-target', v3.preloader,
  ]);
});

test('Windows: a vanilla launch switches Doorstop off in the version\'s own spelling', async () => {
  const v4 = await fixture();
  const launch = await resolve({ vanilla: true, extraArgs: ['-x'] }, { platform: 'win32', lookups: v4.lookups });
  assert.deepEqual(applaunchArgs(launch), ['--doorstop-enabled', 'false', '-x']);
  assert.equal(launch.vanilla, true);
  assert.equal(launch.waitsOnExit, false);

  const v3 = await fixture({ doorstop: '3.4.0' });
  const older = await resolve({ vanilla: true }, { platform: 'win32', lookups: v3.lookups });
  assert.deepEqual(applaunchArgs(older), ['--doorstop-enable', 'false']);
});

test('Windows: Steam is the HKLM install path, then HKCU\'s SteamPath, and with neither the protocol launch', async () => {
  const { lookups } = await fixture();
  const asked = [];
  const hkcu = await resolve({}, { platform: 'win32', lookups: {
    ...lookups,
    registry: async (key, value) => {
      asked.push(`${key} ${value}`);
      return key.startsWith('HKCU') ? 'D:/Games/Steam' : null;
    },
  } });
  assert.equal(hkcu.command, path.join('D:/Games/Steam', 'steam.exe'));
  assert.deepEqual(asked, ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam InstallPath', 'HKCU\\Software\\Valve\\Steam SteamPath']);

  const none = await resolve({ extraArgs: ['-x'] }, { platform: 'win32', lookups: { ...lookups, registry: async () => null } });
  assert.equal(none.source, 'steam-protocol');
  assert.equal(none.command, 'cmd');
  assert.deepEqual(none.ignoredArgs, ['-x']);
});

test('Windows: the game is looked up in the libraries of the Steam folder the registry names, and its Doorstop read from there', async () => {
  const steam = path.join(scratch, `win-steam-${++counter}`);
  const library = path.join(scratch, `win-library-${counter}`);
  await write(path.join(steam, 'steamapps/libraryfolders.vdf'),
    `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${steam}"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${library}"\n\t}\n}\n`);
  const gamePath = path.join(library, 'steamapps/common/Broforce');
  await write(path.join(gamePath, 'winhttp.dll'));
  await write(path.join(gamePath, '.doorstop_version'), '3.4.0\n');
  const found = await findSteamGame({ home: path.join(scratch, 'no-home'), roots: [steam] });
  assert.equal(found.gamePath, gamePath);
  assert.deepEqual(found.searched, [steam, library]);
  const bare = path.join(scratch, `win-bare-steam-${counter}`);
  await fs.mkdir(bare);
  assert.deepEqual(await findSteamGame({ roots: [bare, path.join(scratch, 'no-steam')] }), { gamePath: null, protonPrefix: null, steamapps: null, searched: [bare] },
    'a Steam folder with no steamapps yet is read and holds no game; a missing one is not read');

  const { lookups } = await fixture({ profile: null });
  const asked = [];
  const launch = await resolve({ vanilla: true }, { platform: 'win32', lookups: {
    ...lookups,
    registry: async (key) => (key.startsWith('HKLM') ? steam : null),
    findSteamGame: async (roots) => {
      asked.push(roots);
      return roots ? findSteamGame({ roots }) : { gamePath: null, protonPrefix: null, steamapps: null, searched: [] };
    },
  } });
  assert.deepEqual(asked, [[steam]]);
  assert.deepEqual(applaunchArgs(launch), ['--doorstop-enable', 'false'], 'the game folder\'s Doorstop 3 switched off');
  assert.equal(launch.startCauses.missingGame, null);

  assert.deepEqual(steamRoots('/u', 'darwin'), [path.join('/u', 'Library/Application Support/Steam')]);
  assert.deepEqual(steamRoots('/u', 'win32'), []);
});

test('a Steam launch whose libraries hold no Broforce names that cause beside the others, and one that read no library does not', async () => {
  const { lookups } = await fixture();
  const searched = ['C:/Steam', 'D:/SteamLibrary'];
  const missing = { ...lookups, findSteamGame: async () => ({ gamePath: null, protonPrefix: null, steamapps: null, searched }) };
  for (const platform of ['win32', 'linux']) {
    const launch = await resolve({}, { platform, lookups: missing });
    assert.match(launch.startCauses.missingGame, /Broforce is not in any Steam library this server read \(C:\/Steam, D:\/SteamLibrary\).*BROFORCE_LAUNCH_CMD/, platform);
    assert.match(launch.startCauses.confirmation, /Allow game launch\?/, platform);
  }
  const mac = await resolveLaunchCommand({}, {}, 'darwin', null, missing);
  assert.equal(mac.source, 'steam-protocol');
  assert.match(mac.startCauses.missingGame, /D:\/SteamLibrary/);

  const unread = { ...lookups, findSteamGame: async () => ({ gamePath: null, protonPrefix: null, steamapps: null, searched: [] }) };
  assert.equal((await resolve({}, { platform: 'win32', lookups: unread })).startCauses.missingGame, null);
  assert.equal((await resolveLaunchCommand({}, {}, 'darwin', null, unread)).startCauses, null);
});

test('reg query\'s answer is read for its value, spaces in the path included, and nothing else', () => {
  const answer = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Valve\\Steam\r\n    InstallPath    REG_SZ    C:\\Program Files (x86)\\Steam\r\n\r\n';
  assert.equal(parseRegQuery(answer, 'InstallPath'), 'C:\\Program Files (x86)\\Steam');
  assert.equal(parseRegQuery(answer, 'SteamPath'), null);
  assert.equal(parseRegQuery('', 'InstallPath'), null);
});

test('a program is on PATH only as an executable file, and the profiles root is r2modman\'s for the platform', async () => {
  const bin = path.join(scratch, `bin-${++counter}`);
  await write(path.join(bin, 'steam'));
  await fs.chmod(path.join(bin, 'steam'), 0o755);
  await write(path.join(bin, 'plain'));
  await fs.chmod(path.join(bin, 'plain'), 0o644);
  await fs.mkdir(path.join(bin, 'folder'));
  const env = { PATH: ['/nonexistent', bin].join(path.delimiter) };

  assert.equal(await realOnPath('steam', env), true);
  assert.equal(await realOnPath('plain', env), false);
  assert.equal(await realOnPath('folder', env), false);
  assert.equal(await realOnPath('absent', env), false);
  assert.equal(await realOnPath('steam', {}), false);

  assert.equal(realProfilesRoot({ APPDATA: '/roaming' }, 'win32'), path.join('/roaming', 'r2modmanPlus-local/Broforce/profiles'));
  assert.equal(realProfilesRoot({}, 'win32'), path.join(os.homedir(), 'AppData/Roaming/r2modmanPlus-local/Broforce/profiles'));
  assert.equal(realProfilesRoot({ APPDATA: '/roaming' }, 'linux'), path.join(os.homedir(), '.config/r2modmanPlus-local/Broforce/profiles'));
});

test('the Linux profiles root follows an absolute XDG_CONFIG_HOME, and the log search takes the launch\'s roots in its order', () => {
  const dotConfig = path.join(os.homedir(), '.config/r2modmanPlus-local/Broforce/profiles');
  assert.equal(realProfilesRoot({ XDG_CONFIG_HOME: '/xdg' }, 'linux'), '/xdg/r2modmanPlus-local/Broforce/profiles');
  assert.equal(realProfilesRoot({ XDG_CONFIG_HOME: ' /xdg ' }, 'linux'), '/xdg/r2modmanPlus-local/Broforce/profiles');
  assert.equal(realProfilesRoot({ XDG_CONFIG_HOME: 'relative' }, 'linux'), dotConfig);
  assert.equal(realProfilesRoot({ XDG_CONFIG_HOME: '' }, 'linux'), dotConfig);
  assert.equal(realProfilesRoot({ XDG_CONFIG_HOME: '/xdg', APPDATA: '/roaming' }, 'win32'), path.join('/roaming', 'r2modmanPlus-local/Broforce/profiles'));

  const flatpakProfiles = path.join(realFlatpakDataRoot('linux'), 'profiles');
  const roaming = path.join(os.homedir(), 'AppData/Roaming/r2modmanPlus-local/Broforce/profiles');
  assert.deepEqual(r2modmanProfileRoots({ XDG_CONFIG_HOME: '/xdg', APPDATA: '/roaming' }), [
    '/xdg/r2modmanPlus-local/Broforce/profiles', flatpakProfiles, path.join('/roaming', 'r2modmanPlus-local/Broforce/profiles'), roaming,
  ]);
  assert.deepEqual(r2modmanProfileRoots({}), [dotConfig, flatpakProfiles, roaming]);
});

test('Linux native: the target is the profile\'s real path, with --r2profile and the scripts to make executable', async () => {
  const f = await fixture();
  const linked = path.join(f.home, 'linked-profiles');
  await fs.symlink(f.profiles, linked);

  const launch = await resolve({ extraArgs: ['-x'] }, { lookups: { ...f.lookups, profilesRoot: () => linked } });

  assert.equal(launch.command, 'steam');
  assert.deepEqual(launch.args, [
    '-applaunch', '274190', '--doorstop-enabled', 'true', '--doorstop-target-assembly', f.preloader,
    '--r2profile', 'Default', '-x',
  ]);
  assert.equal(launch.vanilla, false);
  assert.equal(launch.waitsOnExit, false);
  assert.deepEqual(launch.prepare, { scriptsDir: path.join(linked, 'Default') });
});

test('Linux: a vanilla launch carries no --r2profile and prepares nothing, so the wrapper takes its own vanilla path', async () => {
  const f = await fixture();
  const launch = await resolve({ vanilla: true, extraArgs: ['-x'] }, { lookups: f.lookups });

  assert.deepEqual(applaunchArgs(launch), ['--doorstop-enabled', 'false', '-x']);
  assert.equal(launch.vanilla, true);
  assert.equal(launch.prepare, null);
  assert.ok(!launch.args.includes('--vanilla'), 'the path spells vanilla its own way');
});

test('the Doorstop version is the profile\'s, then the game folder\'s, then 3', async () => {
  const fromGame = await fixture({ doorstop: null, gameFiles: { '.doorstop_version': '4.1.0' } });
  assert.equal(applaunchArgs(await resolve({}, { lookups: fromGame.lookups }))[0], '--doorstop-enabled');

  const profileWins = await fixture({ doorstop: '3.4.0', gameFiles: { '.doorstop_version': '4.1.0' } });
  assert.equal(applaunchArgs(await resolve({}, { lookups: profileWins.lookups }))[0], '--doorstop-enable');

  const neither = await fixture({ doorstop: null });
  assert.deepEqual(applaunchArgs(await resolve({ vanilla: true }, { lookups: neither.lookups })), ['--doorstop-enable', 'false']);

  const garbled = await fixture({ doorstop: 'unknown' });
  assert.equal(applaunchArgs(await resolve({}, { lookups: garbled.lookups }))[0], '--doorstop-enable');
});

test('Linux Proton: the target is Z: plus the real path, and the prefix\'s user.reg is the thing to prepare', async () => {
  const f = await fixture({ gameFiles: { 'Broforce.exe': '' } });
  const launch = await resolve({}, { lookups: f.lookups });

  assert.deepEqual(applaunchArgs(launch), [
    '--doorstop-enabled', 'true', '--doorstop-target-assembly', `Z:${f.preloader}`, '--r2profile', 'Default',
  ]);
  assert.deepEqual(launch.prepare, { userReg: path.join(f.steamapps, 'compatdata/274190/pfx/user.reg') });
});

test('BROFORCE_LAUNCH_TYPE decides over auto, which follows .forceproton and a .exe in the game folder', async () => {
  const isProton = async (lookups, env = {}) => 'userReg' in (await resolve({}, { env, lookups })).prepare;

  assert.equal(await isProton((await fixture()).lookups), false, 'nothing in the folder is native');
  assert.equal(await isProton((await fixture({ gameFiles: { '.forceproton': '' } })).lookups), true);
  assert.equal(await isProton((await fixture({ gameFiles: { 'BROFORCE.EXE': '' } })).lookups), true);

  const withExe = (await fixture({ gameFiles: { 'Broforce.exe': '' } })).lookups;
  assert.equal(await isProton(withExe, { BROFORCE_LAUNCH_TYPE: 'native' }), false);
  assert.equal(await isProton((await fixture()).lookups, { BROFORCE_LAUNCH_TYPE: 'proton' }), true);
  assert.equal(await isProton(withExe, { BROFORCE_LAUNCH_TYPE: 'auto' }), true);

  const refused = resolve({}, { env: { BROFORCE_LAUNCH_TYPE: 'wine' }, lookups: withExe });
  await assert.rejects(refused, (err) => err.code === LAUNCH_REFUSED && /BROFORCE_LAUNCH_TYPE must be auto, native or proton/.test(err.message));
});

test('the Steam executable is steam on PATH, else the first root holding steam.sh, Flatpak\'s through flatpak, never the snap\'s', async () => {
  const f = await fixture();
  const plain = path.join(scratch, `roots-${++counter}/plain`);
  const second = path.join(scratch, `roots-${counter}/second`);
  const flatpakRoot = path.join(scratch, `roots-${counter}/home`, FLATPAK_STEAM_ROOT);
  await write(path.join(second, 'steam.sh'));
  await write(path.join(flatpakRoot, 'steam.sh'));
  const withRoots = (roots, onPath) => ({ ...f.lookups, steamRoots: () => roots, onPath: async (name) => onPath.includes(name) });

  assert.equal((await resolve({}, { lookups: withRoots([second], ['steam']) })).command, 'steam');

  const script = await resolve({}, { lookups: withRoots([plain, second], []) });
  assert.equal(script.command, path.join(second, 'steam.sh'), 'a root with no steam.sh is passed over');
  assert.equal(script.args[0], '-applaunch');

  const flatpak = await resolve({}, { lookups: withRoots([plain, flatpakRoot], ['flatpak']) });
  assert.equal(flatpak.command, 'flatpak');
  assert.deepEqual(flatpak.args.slice(0, 4), ['run', 'com.valvesoftware.Steam', '-applaunch', '274190']);

  const noFlatpak = await resolve({}, { lookups: withRoots([flatpakRoot], []) });
  assert.equal(noFlatpak.source, 'steam-protocol', 'its steam.sh cannot run outside the sandbox');
  assert.equal(noFlatpak.command, 'xdg-open');

  assert.equal((await resolve({}, { lookups: withRoots([], []) })).source, 'steam-protocol');

  const snapRoot = path.join(scratch, `roots-${counter}/home`, SNAP_STEAM_ROOT);
  await write(path.join(snapRoot, 'steam.sh'));
  assert.equal((await resolve({}, { lookups: withRoots([snapRoot], ['steam']) })).command, 'steam', 'the snap\'s steam is the one on PATH');
  const noSnapCommand = await resolve({}, { lookups: withRoots([snapRoot, second], []) });
  assert.equal(noSnapCommand.command, path.join(second, 'steam.sh'), 'the snap\'s steam.sh cannot run outside its confinement');
  assert.equal((await resolve({}, { lookups: withRoots([snapRoot], ['flatpak']) })).source, 'steam-protocol');
});

test('BROFORCE_PROFILE names a profile by name or by its folder, and one with no Unity Mod Manager refuses the launch', async () => {
  const f = await fixture({ profile: 'Modded' });
  const byName = await resolve({}, { env: { BROFORCE_PROFILE: 'Modded' }, lookups: f.lookups });
  assert.ok(byName.args.includes(f.preloader));
  assert.deepEqual(byName.args.slice(-2), ['--r2profile', 'Modded']);

  const moved = path.join(scratch, `moved-${++counter}/Broforce/profiles/Elsewhere`);
  const movedPreloader = path.join(moved, 'UMM/Core/UnityModManager.dll');
  await write(movedPreloader);
  const byPath = await resolve({}, { env: { BROFORCE_PROFILE: moved }, lookups: f.lookups });
  assert.ok(byPath.args.includes(movedPreloader));
  assert.deepEqual(byPath.args.slice(-2), ['--r2profile', 'Elsewhere']);

  for (const platform of ['linux', 'win32']) {
    for (const vanilla of [false, true]) {
      await assert.rejects(
        resolve({ vanilla }, { env: { BROFORCE_PROFILE: 'Absent' }, platform, lookups: f.lookups }),
        (err) => err.code === LAUNCH_REFUSED &&
          err.message.includes(path.join(f.profiles, 'Absent/UMM/Core/UnityModManager.dll')) &&
          /BROFORCE_PROFILE/.test(err.message) && /BROFORCE_LAUNCH_CMD/.test(err.message),
      );
    }
  }
});

test('no r2modman profile: a modded launch carries no Doorstop arguments and prepares nothing', async () => {
  for (const f of [await fixture({ profile: null }), await fixture({ profile: 'Other' })]) {
    const launch = await resolve({ extraArgs: ['-x'] }, { lookups: f.lookups });
    assert.deepEqual(applaunchArgs(launch), ['-x']);
    assert.equal(launch.vanilla, false);
    assert.equal(launch.prepare, null);
    assert.equal(launch.waitsOnExit, false);
  }

  const proton = await fixture({ profile: null, gameFiles: { 'Broforce.exe': '' } });
  assert.equal((await resolve({}, { lookups: proton.lookups })).prepare, null, 'no user.reg write for a Doorstop the server did not point');
});

test('no r2modman profile: vanilla is the game folder\'s Doorstop switched off, when it holds one', async () => {
  const cases = [
    [{ 'winhttp.dll': '' }, ['--doorstop-enable', 'false']],
    [{ 'doorstop_config.ini': '', '.doorstop_version': '4.4.1' }, ['--doorstop-enabled', 'false']],
    [{ 'run_umm.sh': '', '.doorstop_version': '3.4.0' }, ['--doorstop-enable', 'false']],
    [{ 'run_umm.sh': '', '.doorstop_version': '4.4.1' }, ['--doorstop-enabled', 'false']],
  ];
  for (const [gameFiles, expected] of cases) {
    const f = await fixture({ profile: null, gameFiles });
    const launch = await resolve({ vanilla: true }, { lookups: f.lookups });
    assert.deepEqual(applaunchArgs(launch), expected, Object.keys(gameFiles).join());
    assert.equal(launch.vanilla, true);
    assert.deepEqual(launch.ignoredArgs, []);
  }
});

test('no r2modman profile and no Doorstop in the game folder: vanilla is not honored and says so', async () => {
  for (const f of [await fixture({ profile: null }), await fixture({ profile: null, gameFiles: { 'run_umm.sh': '' } })]) {
    const launch = await resolve({ vanilla: true, extraArgs: ['-x'] }, { lookups: f.lookups });
    assert.deepEqual(applaunchArgs(launch), ['-x']);
    assert.equal(launch.vanilla, false);
    assert.deepEqual(launch.ignoredArgs, ['--vanilla']);
    assert.match(launch.ignoredReason, /holds no Doorstop to switch off/);
  }
});

test('Linux refuses a Doorstop target or launchArgs token holding a space; Windows does not', async () => {
  const spaced = await fixture({ root: `with space-${++counter}` });
  await assert.rejects(
    resolve({}, { lookups: spaced.lookups }),
    (err) => err.code === LAUNCH_REFUSED && /issue 8315/.test(err.message) && err.message.includes(spaced.preloader),
  );
  assert.ok((await resolve({}, { platform: 'win32', lookups: spaced.lookups })).args.includes(spaced.preloader));

  const f = await fixture();
  await assert.rejects(
    resolve({ extraArgs: ['two words'] }, { lookups: f.lookups }),
    (err) => err.code === LAUNCH_REFUSED && /launchArgs token "two words"/.test(err.message),
  );
  await assert.rejects(resolve({ vanilla: true, extraArgs: ['two words'] }, { lookups: f.lookups }), /issue 8315/);

  const named = await fixture({ profile: 'My Mods' });
  await assert.rejects(resolve({}, { env: { BROFORCE_PROFILE: 'My Mods' }, lookups: named.lookups }), /issue 8315/);
  assert.ok((await resolve({ extraArgs: ['two words'] }, { platform: 'win32', lookups: f.lookups })).args.includes('two words'));
});

test('the likely causes are split by what each launch path can actually hit', async () => {
  const native = await resolve({}, { lookups: (await fixture()).lookups });
  assert.match(native.startCauses.confirmation, /Allow game launch\?/);
  assert.match(native.startCauses.launchOptions, /Steam Launch Options must run r2modman's linux_wrapper\.sh before %command%, as r2modman's setup screen gives them/);
  assert.doesNotMatch(native.startCauses.launchOptions, /only with/);

  const proton = await resolve({}, { lookups: (await fixture({ gameFiles: { 'Broforce.exe': '' } })).lookups });
  assert.match(proton.startCauses.launchOptions, /under Proton, Broforce's Steam Launch Options must be empty/);

  const windows = await resolve({}, { platform: 'win32', lookups: (await fixture()).lookups });
  assert.match(windows.startCauses.confirmation, /Allow game launch\?/);
  assert.equal(windows.startCauses.launchOptions, null);

  const vanillaNative = await resolve({ vanilla: true }, { lookups: (await fixture()).lookups });
  assert.equal(vanillaNative.startCauses.launchOptions, null, 'a vanilla launch needs no wrapper');
});

test('resolveSteamLaunch answers null on macOS, leaving the protocol launch', async () => {
  assert.equal(await resolveSteamLaunch({}, { env: {}, platform: 'darwin', lookups: {} }), null);
  const mac = await resolveLaunchCommand({ vanilla: true, extraArgs: ['-x'] }, {}, 'darwin', null, {
    findSteamGame: async () => ({ gamePath: null, protonPrefix: null, steamapps: null, searched: [] }),
  });
  assert.equal(mac.command, 'open');
  assert.deepEqual(mac.ignoredArgs, ['--vanilla', '-x']);
});

const FLATPAK = 'steam-flatpak-r2modman';

test('a profile name is looked up in r2modman\'s folder and the Flatpak r2modman\'s, unset meaning Default, and an absent one names both', async () => {
  assert.equal(realFlatpakDataRoot('linux'), path.join(os.homedir(), '.var/app/io.github.ebkr.r2modman/config/r2modmanPlus-local/Broforce'));
  assert.equal(realFlatpakDataRoot('win32'), null);

  const regularOnly = await fixture({ profile: 'Mine' });
  const regular = await resolve({}, { env: { BROFORCE_PROFILE: 'Mine' }, lookups: regularOnly.lookups });
  assert.equal(regular.source, 'steam-applaunch');
  assert.ok(regular.args.includes(regularOnly.preloader));
  const regularDefault = await fixture({ flatpakProfile: 'Other' });
  assert.equal((await resolve({}, { lookups: regularDefault.lookups })).source, 'steam-applaunch');

  const flatpakOnly = await fixture({ profile: null, flatpakProfile: 'Mine' });
  const named = await resolve({}, { env: { BROFORCE_PROFILE: 'Mine' }, lookups: flatpakOnly.lookups });
  assert.equal(named.source, FLATPAK);
  assert.equal(named.prepare.wrapperArgs.file, path.join(flatpakOnly.flatpakRoot, 'wrapper_args.txt'));
  assert.ok(named.prepare.wrapperArgs.text.includes(flatpakOnly.flatpakPreloader));

  const defaults = await fixture({ profile: null, flatpakProfile: 'Default' });
  assert.equal((await resolve({}, { lookups: defaults.lookups })).source, FLATPAK);

  await assert.rejects(
    resolve({}, { env: { BROFORCE_PROFILE: 'Absent' }, lookups: flatpakOnly.lookups }),
    (err) => err.code === LAUNCH_REFUSED &&
      err.message.includes(path.join(flatpakOnly.profiles, 'Absent/UMM/Core/UnityModManager.dll')) &&
      err.message.includes(path.join(flatpakOnly.flatpakRoot, 'profiles/Absent/UMM/Core/UnityModManager.dll')),
  );
  await assert.rejects(
    resolve({}, { env: { BROFORCE_PROFILE: 'Mine' }, platform: 'win32', lookups: flatpakOnly.lookups }),
    (err) => err.code === LAUNCH_REFUSED && !err.message.includes(flatpakOnly.flatpakRoot),
    'Windows has no Flatpak r2modman',
  );
});

test('a profile name in both r2modman folders refuses the launch, naming both preloaders, unset meaning Default', async () => {
  const cases = [
    [await fixture({ flatpakProfile: 'Default' }), {}],
    [await fixture({ profile: 'Shared', flatpakProfile: 'Shared' }), { BROFORCE_PROFILE: 'Shared' }],
  ];
  for (const [f, env] of cases) {
    for (const vanilla of [false, true]) {
      await assert.rejects(
        resolve({ vanilla }, { env, lookups: f.lookups }),
        (err) => err.code === LAUNCH_REFUSED && err.message.startsWith('Nothing was launched:') &&
          err.message.includes(f.preloader) && err.message.includes(f.flatpakPreloader) &&
          /Set BROFORCE_PROFILE to the full path of the profile/.test(err.message) &&
          /BROFORCE_PROFILE_FLATPAK to true for the Flatpak r2modman or false for the regular one\.$/.test(err.message),
        JSON.stringify(env),
      );
    }
    assert.equal((await resolve({}, { env: { BROFORCE_PROFILE: f.profileDir }, lookups: f.lookups })).source, 'steam-applaunch');
    assert.equal((await resolve({}, { env: { BROFORCE_PROFILE: f.flatpakProfileDir }, lookups: f.lookups })).source, FLATPAK);
    assert.ok((await resolve({}, { env, platform: 'win32', lookups: f.lookups })).args.includes(f.preloader), 'Windows has no Flatpak r2modman');
  }
});

test('an absolute BROFORCE_PROFILE is a Flatpak profile when it lies under the Flatpak r2modman\'s profiles folder', async () => {
  const f = await fixture({ flatpakProfile: 'Mine' });
  for (const given of [f.flatpakProfileDir, `${f.flatpakProfileDir}/`]) {
    const launch = await resolve({}, { env: { BROFORCE_PROFILE: given }, lookups: f.lookups });
    assert.equal(launch.source, FLATPAK, given);
    assert.ok(launch.prepare.wrapperArgs.text.endsWith('--r2profile\nMine'), launch.prepare.wrapperArgs.text);
  }

  assert.equal((await resolve({}, { env: { BROFORCE_PROFILE: f.profileDir }, lookups: f.lookups })).source, 'steam-applaunch');
  const beside = path.join(f.flatpakRoot, 'profiles-old/Mine');
  await write(path.join(beside, 'UMM/Core/UnityModManager.dll'));
  assert.equal((await resolve({}, { env: { BROFORCE_PROFILE: beside }, lookups: f.lookups })).source, 'steam-applaunch');
});

test('BROFORCE_PROFILE_FLATPAK true makes an absolute BROFORCE_PROFILE a Flatpak profile wherever it is, its data folder two levels up', async () => {
  const f = await fixture();
  const data = path.join(scratch, `moved-flatpak-${++counter}/Broforce`);
  const moved = path.join(data, 'profiles/Mine');
  const movedPreloader = path.join(moved, 'UMM/Core/UnityModManager.dll');
  await write(movedPreloader);
  await write(path.join(moved, '.doorstop_version'), '4.4.1\n');

  assert.equal((await resolve({}, { env: { BROFORCE_PROFILE: moved }, lookups: f.lookups })).source, 'steam-applaunch');
  for (const [given, setting] of [[moved, 'true'], [`${moved}/`, ' TRUE ']]) {
    const launch = await resolve({}, { env: { BROFORCE_PROFILE: given, BROFORCE_PROFILE_FLATPAK: setting }, lookups: f.lookups });
    assert.equal(launch.source, FLATPAK, setting);
    assert.equal(launch.prepare.wrapperArgs.file, path.join(data, 'wrapper_args.txt'));
    assert.equal(launch.prepare.wrapperArgs.text, [
      path.join(data, 'linux_wrapper.sh'), '--doorstop-enabled', 'true', '--doorstop-target-assembly', movedPreloader, '--r2profile', 'Mine',
    ].join('\n'));
    assert.ok(launch.startCauses.launchOptions.includes(`"${path.join(data, 'web_start_wrapper.sh')}" before %command%`), launch.startCauses.launchOptions);
  }
  const windows = await resolve({}, { env: { BROFORCE_PROFILE: moved, BROFORCE_PROFILE_FLATPAK: 'true' }, platform: 'win32', lookups: f.lookups });
  assert.equal(windows.source, 'steam-applaunch', 'Windows has no Flatpak r2modman');
});

test('BROFORCE_PROFILE_FLATPAK true looks a profile name up in the Flatpak r2modman\'s folder alone, unset meaning Default', async () => {
  const both = await fixture({ profile: 'Shared', flatpakProfile: 'Shared' });
  const named = await resolve({}, { env: { BROFORCE_PROFILE: 'Shared', BROFORCE_PROFILE_FLATPAK: 'true' }, lookups: both.lookups });
  assert.equal(named.source, FLATPAK);
  assert.ok(named.prepare.wrapperArgs.text.includes(both.flatpakPreloader));
  const defaults = await fixture({ flatpakProfile: 'Default' });
  assert.equal((await resolve({}, { env: { BROFORCE_PROFILE_FLATPAK: 'true' }, lookups: defaults.lookups })).source, FLATPAK);

  const regularOnly = await fixture({ profile: 'Mine' });
  await assert.rejects(
    resolve({}, { env: { BROFORCE_PROFILE: 'Mine', BROFORCE_PROFILE_FLATPAK: 'true' }, lookups: regularOnly.lookups }),
    (err) => err.code === LAUNCH_REFUSED && err.message.includes(path.join(regularOnly.flatpakRoot, 'profiles/Mine/UMM/Core/UnityModManager.dll')) &&
      !err.message.includes(regularOnly.preloader),
  );
  const regularDefault = await fixture();
  const unset = await resolve({}, { env: { BROFORCE_PROFILE_FLATPAK: 'true' }, lookups: regularDefault.lookups });
  assert.equal(unset.source, 'steam-applaunch');
  assert.ok(!unset.args.includes(regularDefault.preloader), 'the regular Default is never consulted');
  assert.equal(unset.prepare, null);
});

test('BROFORCE_PROFILE_FLATPAK false looks a name up in the regular r2modman\'s folder alone, and never makes an absolute path a Flatpak profile', async () => {
  const both = await fixture({ profile: 'Shared', flatpakProfile: 'Shared' });
  const named = await resolve({}, { env: { BROFORCE_PROFILE: 'Shared', BROFORCE_PROFILE_FLATPAK: 'false' }, lookups: both.lookups });
  assert.equal(named.source, 'steam-applaunch');
  assert.ok(named.args.includes(both.preloader));
  const defaults = await fixture({ flatpakProfile: 'Default' });
  assert.ok((await resolve({}, { env: { BROFORCE_PROFILE_FLATPAK: 'False' }, lookups: defaults.lookups })).args.includes(defaults.preloader));

  const underFlatpak = await resolve({}, { env: { BROFORCE_PROFILE: both.flatpakProfileDir, BROFORCE_PROFILE_FLATPAK: 'false' }, lookups: both.lookups });
  assert.equal(underFlatpak.source, 'steam-applaunch');
  assert.ok(underFlatpak.args.includes(both.flatpakPreloader));

  const flatpakOnly = await fixture({ profile: null, flatpakProfile: 'Mine' });
  await assert.rejects(
    resolve({}, { env: { BROFORCE_PROFILE: 'Mine', BROFORCE_PROFILE_FLATPAK: 'false' }, lookups: flatpakOnly.lookups }),
    (err) => err.code === LAUNCH_REFUSED && err.message.includes(path.join(flatpakOnly.profiles, 'Mine/UMM/Core/UnityModManager.dll')) &&
      !err.message.includes(flatpakOnly.flatpakRoot),
  );
});

test('BROFORCE_PROFILE_FLATPAK other than true or false refuses a Linux launch, and empty is unset', async () => {
  const f = await fixture({ flatpakProfile: 'Default' });
  for (const setting of ['yes', '1', 'flatpak']) {
    for (const vanilla of [false, true]) {
      await assert.rejects(
        resolve({ vanilla }, { env: { BROFORCE_PROFILE_FLATPAK: setting }, lookups: f.lookups }),
        (err) => err.code === LAUNCH_REFUSED &&
          err.message === `Nothing was launched: BROFORCE_PROFILE_FLATPAK must be true or false, not "${setting}".`,
      );
    }
  }
  for (const setting of ['', '  ']) {
    await assert.rejects(resolve({}, { env: { BROFORCE_PROFILE_FLATPAK: setting }, lookups: f.lookups }), /in both the regular and the Flatpak r2modman/);
  }
  assert.ok((await resolve({}, { env: { BROFORCE_PROFILE_FLATPAK: 'yes' }, platform: 'win32', lookups: f.lookups })).args.includes(f.preloader), 'read on Linux only');
});

test('a modded Flatpak launch writes r2modman\'s lines to wrapper_args.txt: linux_wrapper.sh or -- first, then Doorstop and launchArgs, spaces kept', async () => {
  setProcReader(fakeProcReader({}));
  const requested = composeExtraLaunchArgs({ launchArgs: '-x "two words"' });

  const native = await fixture({ profile: null, flatpakProfile: 'Default' });
  const launch = await resolve(requested, { lookups: native.lookups });
  assert.equal(launch.command, 'xdg-open');
  assert.deepEqual(launch.args, ['steam://run/274190/']);
  assert.equal(launch.display, 'xdg-open steam://run/274190/');
  assert.equal(launch.vanilla, false);
  assert.deepEqual(launch.ignoredArgs, []);
  assert.equal(launch.waitsOnExit, false);
  assert.equal(launch.prepare.scriptsDir, native.flatpakProfileDir);
  assert.equal(launch.startCauses.confirmation, null, 'steam://run carries no arguments for Steam to confirm');
  const lines = [
    path.join(native.flatpakRoot, 'linux_wrapper.sh'),
    '--doorstop-enabled', 'true', '--doorstop-target-assembly', native.flatpakPreloader, '--r2profile', 'Default', '-x', 'two words',
  ].join('\n');
  assert.equal(launch.prepare.wrapperArgs.text, lines);
  assert.deepEqual(await prepare(launch.prepare), []);
  assert.equal(await fs.readFile(path.join(native.flatpakRoot, 'wrapper_args.txt'), 'utf8'), lines);

  const proton = await fixture({ profile: null, flatpakProfile: 'Default', doorstop: '3.4.0', gameFiles: { 'Broforce.exe': '' } });
  const viaProton = await resolve(requested, { lookups: proton.lookups });
  assert.equal(viaProton.prepare.wrapperArgs.text, [
    '--', '--doorstop-enable', 'true', '--doorstop-target', `Z:${proton.flatpakPreloader}`, '--r2profile', 'Default', '-x', 'two words',
  ].join('\n'));
  assert.equal(viaProton.prepare.userReg, path.join(proton.steamapps, 'compatdata/274190/pfx/user.reg'));
  setProcReader(null);
});

test('a vanilla Flatpak launch writes r2modman\'s vanilla arguments the same way, honored with nothing ignored', async () => {
  const native = await fixture({ profile: null, flatpakProfile: 'Default' });
  const launch = await resolve({ vanilla: true, extraArgs: ['-x', 'two words'] }, { lookups: native.lookups });
  assert.equal(launch.vanilla, true);
  assert.deepEqual(launch.ignoredArgs, []);
  assert.deepEqual(Object.keys(launch.prepare), ['wrapperArgs'], 'a vanilla launch prepares nothing else');
  assert.equal(launch.prepare.wrapperArgs.text,
    [path.join(native.flatpakRoot, 'linux_wrapper.sh'), '--doorstop-enabled', 'false', '-x', 'two words'].join('\n'));

  const proton = await fixture({ profile: null, flatpakProfile: 'Default', doorstop: '3.4.0', gameFiles: { 'Broforce.exe': '' } });
  const viaProton = await resolve({ vanilla: true }, { lookups: proton.lookups });
  assert.equal(viaProton.prepare.wrapperArgs.text, ['--', '--doorstop-enable', 'false'].join('\n'));
  assert.deepEqual(Object.keys(viaProton.prepare), ['wrapperArgs']);
});

test('a Flatpak launch refuses only an argument the wrapper cannot read back: a line break, an empty one, one starting with #', async () => {
  const f = await fixture({ profile: null, flatpakProfile: 'Default' });
  for (const unreadable of ['one\ntwo', '', '#tag']) {
    for (const vanilla of [false, true]) {
      await assert.rejects(
        resolve({ vanilla, extraArgs: ['-x', unreadable] }, { lookups: f.lookups }),
        (err) => err.code === LAUNCH_REFUSED && /reads one argument per line/.test(err.message) && err.message.includes(JSON.stringify(unreadable)),
      );
    }
  }
  assert.equal((await resolve({ extraArgs: ['a b', ' ', 'x#y'] }, { lookups: f.lookups })).source, FLATPAK);
});

test('withdrawing blanks wrapper_args.txt only while it still holds what the server wrote', async () => {
  const f = await fixture({ profile: null, flatpakProfile: 'Default' });
  const file = path.join(f.flatpakRoot, 'wrapper_args.txt');
  const launch = await resolve({ vanilla: true }, { lookups: f.lookups });

  await write(file, launch.prepare.wrapperArgs.text);
  assert.equal(await withdrawWrapperArgs(launch.prepare), false, 'a file this launch never wrote is not its own');

  await prepare(launch.prepare);
  assert.equal(await withdrawWrapperArgs(launch.prepare), true);
  assert.equal(await fs.readFile(file, 'utf8'), '');
  assert.equal(await withdrawWrapperArgs(launch.prepare), false);

  await prepare(launch.prepare);
  await fs.writeFile(file, '\n');
  assert.equal(await withdrawWrapperArgs(launch.prepare), false, 'what web_start_wrapper.sh leaves once it has read the file');
  assert.equal(await fs.readFile(file, 'utf8'), '\n');

  assert.equal(await withdrawWrapperArgs(null), false);
  assert.equal(await withdrawWrapperArgs({ scriptsDir: f.flatpakProfileDir }), false);
});

test('the pre-flight refuses a Flatpak data folder or wrapper_args.txt it could not write, and passes a file not yet there', async () => {
  const f = await fixture({ profile: null, flatpakProfile: 'Default' });
  const file = path.join(f.flatpakRoot, 'wrapper_args.txt');
  const target = { wrapperArgs: { file, text: '--' } };
  await preflightSteamLaunch(target);

  await write(file, '');
  await fs.chmod(file, 0o444);
  await assert.rejects(preflightSteamLaunch(target), (err) => err.code === 'EACCES');
  await fs.chmod(file, 0o644);

  await fs.chmod(f.flatpakRoot, 0o555);
  await assert.rejects(preflightSteamLaunch(target), (err) => err.code === 'EACCES');
  await fs.chmod(f.flatpakRoot, 0o755);
});

const USER_REG = 'WINE REGISTRY Version 2\n;; All keys relative to \\\\User\n\n' +
  '[Software\\\\Wine\\\\Debug] 1700000000\n#time=1d9\n"RelayExclude"="ntdll"\n\n';
const OVERRIDES = '[Software\\\\Wine\\\\DllOverrides] 1700000000\n#time=1d9\n"d3d9"="native"\n\n';

test('the winhttp override goes into its section, corrects a wrong value, and leaves a right one alone', () => {
  const added = withWinhttpOverride(USER_REG + OVERRIDES);
  assert.ok(added.includes('"d3d9"="native"\n"winhttp"="native,builtin"\n\n'), added);
  assert.ok(added.startsWith(USER_REG), 'other sections are untouched');
  assert.equal(withWinhttpOverride(added), added);

  const wrong = withWinhttpOverride(USER_REG + OVERRIDES.replace('"d3d9"="native"', '"winhttp"="builtin"'));
  assert.ok(wrong.includes('"winhttp"="native,builtin"'));
  assert.ok(!wrong.includes('"winhttp"="builtin"'));

  const noSection = withWinhttpOverride(USER_REG);
  assert.ok(noSection.endsWith('[Software\\\\Wine\\\\DllOverrides]\n"winhttp"="native,builtin"\n'), noSection);
  assert.ok(noSection.startsWith(USER_REG.trimEnd()));

  const atEnd = withWinhttpOverride(USER_REG + OVERRIDES.trimEnd());
  assert.ok(atEnd.endsWith('"d3d9"="native"\n"winhttp"="native,builtin"'), atEnd);
});

const prepare = (target, options = {}) => prepareSteamLaunch(target, { waitMs: configureLaunchTiming().wineserverExitMs, pollMs: 10, sleep: (ms) => new Promise((done) => setTimeout(done, ms)), ...options });

async function fixturePrefix(text = USER_REG + OVERRIDES) {
  const pfx = path.join(scratch, `prefix-${++counter}/compatdata/274190/pfx`);
  const userReg = path.join(pfx, 'user.reg');
  await write(userReg, text);
  return { pfx, userReg };
}

const WINESERVER = (prefix, extra = {}) => ({ comm: 'wineserver', environ: `HOME=/h WINEPREFIX=${prefix} LANG=C`, startTicks: 5, ...extra });

test('the user.reg write keeps a .bak only when it changes the file, in the fixture prefix', async () => {
  setProcReader(fakeProcReader({}));
  const { userReg } = await fixturePrefix();

  assert.deepEqual(await prepare({ userReg }), []);
  const written = await fs.readFile(userReg, 'utf8');
  assert.ok(written.includes('"winhttp"="native,builtin"'));
  assert.equal(await fs.readFile(`${userReg}.bak`, 'utf8'), USER_REG + OVERRIDES);

  await fs.rm(`${userReg}.bak`);
  assert.deepEqual(await prepare({ userReg }), []);
  assert.equal(existsSync(`${userReg}.bak`), false, 'an unchanged file keeps no copy');
  assert.equal(await fs.readFile(userReg, 'utf8'), written);
  setProcReader(null);
});

test('a prefix with no user.reg yet is a note, not a failure, and passes the pre-flight', async () => {
  setProcReader(fakeProcReader({}));
  const missing = path.join(scratch, `prefix-${++counter}/pfx/user.reg`);
  for (const userReg of [missing, null]) {
    await preflightSteamLaunch({ userReg });
    const notes = await prepare({ userReg });
    assert.equal(notes.length, 1);
    assert.match(notes[0], /No Proton prefix holds a user\.reg yet/);
  }
  assert.equal(existsSync(missing), false, 'the server never invents a prefix');
  setProcReader(null);
});

test('the write waits for this prefix\'s wineserver to exit, and takes what it saved as it exited', async () => {
  const { pfx, userReg } = await fixturePrefix(USER_REG);
  let sleeps = 0;
  const alive = fakeProcReader({ 900: WINESERVER(`${pfx}/`) });
  setProcReader(alive);
  const notes = await prepare({ userReg }, {
    sleep: async () => {
      if (++sleeps < 3) return;
      await fs.writeFile(userReg, USER_REG + OVERRIDES);
      setProcReader(fakeProcReader({}));
    },
  });

  assert.deepEqual(notes, []);
  assert.equal(sleeps, 3);
  const written = await fs.readFile(userReg, 'utf8');
  assert.ok(written.includes('"d3d9"="native"\n"winhttp"="native,builtin"'), 'the read came after its save, not before it');
  setProcReader(null);
});

test('a wineserver is this prefix\'s by WINEPREFIX, through a symlink and a trailing slash, and no other is waited on', async () => {
  const { pfx, userReg } = await fixturePrefix();
  const linked = path.join(path.dirname(pfx), 'linked-pfx');
  await fs.symlink(pfx, linked);

  assert.equal(await wineserverHoldsPrefix(pfx, fakeProcReader({ 900: WINESERVER(`${linked}/`) })), true, 'Proton\'s own form, by another path');
  assert.equal(await wineserverHoldsPrefix(`${linked}/`, fakeProcReader({ 900: WINESERVER(pfx) })), true);

  const others = {
    900: WINESERVER('/other/compatdata/1/pfx/'),
    901: WINESERVER(`${pfx}/`, { state: 'Z' }),
    902: { comm: 'wineserver', environ: 'HOME=/h' },
    903: { comm: 'wineserver' },
    904: { comm: 'bash', environ: `WINEPREFIX=${pfx}/` },
  };
  setProcReader(fakeProcReader(others));
  assert.equal(await wineserverHoldsPrefix(pfx), false);
  let slept = false;
  assert.deepEqual(await prepare({ userReg }, { sleep: async () => { slept = true; } }), []);
  assert.equal(slept, false);
  setProcReader(null);
});

test('past the bound the override is written anyway and the reply says it may be lost', async () => {
  const { pfx, userReg } = await fixturePrefix();
  setProcReader(fakeProcReader({ 900: WINESERVER(`${pfx}/`) }));

  const started = Date.now();
  const notes = await prepare({ userReg }, { waitMs: 100 });

  assert.ok(Date.now() - started >= 100, 'the bound was waited out');
  assert.equal(notes.length, 1);
  assert.match(notes[0], /still held the Proton prefix after 0\.1s/);
  assert.match(notes[0], /may be lost/);
  assert.ok((await fs.readFile(userReg, 'utf8')).includes('"winhttp"="native,builtin"'));
  setProcReader(null);
});

test('a cancel during the wait stops it and writes nothing', async () => {
  const { pfx, userReg } = await fixturePrefix();
  setProcReader(fakeProcReader({ 900: WINESERVER(`${pfx}/`) }));
  const controller = new AbortController();

  await assert.rejects(
    prepare({ userReg }, { waitMs: 20000, signal: controller.signal, sleep: async () => controller.abort() }),
    (err) => err.code === COMMAND_CANCELED,
  );
  assert.equal(await fs.readFile(userReg, 'utf8'), USER_REG + OVERRIDES);
  setProcReader(null);
});

test('the pre-flight refuses a user.reg or a folder it could not write, and a profile script it cannot chmod', async () => {
  const { pfx, userReg } = await fixturePrefix();
  await preflightSteamLaunch({ userReg });

  await fs.chmod(userReg, 0o444);
  await assert.rejects(preflightSteamLaunch({ userReg }), (err) => err.code === 'EACCES');
  await fs.chmod(userReg, 0o644);

  await fs.chmod(pfx, 0o555);
  await assert.rejects(preflightSteamLaunch({ userReg }), (err) => err.code === 'EACCES');
  await fs.chmod(pfx, 0o755);

  await fs.rm(userReg);
  await fs.mkdir(userReg);
  await assert.rejects(preflightSteamLaunch({ userReg }), (err) => err.code === 'EISDIR');

  const f = await fixture();
  await fs.symlink(path.join(f.profileDir, 'gone'), path.join(f.profileDir, 'run_umm.sh'));
  await assert.rejects(preflightSteamLaunch({ scriptsDir: f.profileDir }), (err) => err.code === 'ENOENT');
  await preflightSteamLaunch(null);
});

test('a native launch makes the profile\'s scripts executable, through a symlinked profile too', async () => {
  const f = await fixture();
  await write(path.join(f.profileDir, 'run_umm.sh'), '#!/bin/sh\n');
  await write(path.join(f.profileDir, 'notes.txt'), '');
  await fs.chmod(path.join(f.profileDir, 'run_umm.sh'), 0o644);
  await fs.chmod(path.join(f.profileDir, 'notes.txt'), 0o644);
  const linked = path.join(f.home, 'linked-profile');
  await fs.symlink(f.profileDir, linked);

  await preflightSteamLaunch({ scriptsDir: linked });

  assert.equal((await fs.stat(path.join(f.profileDir, 'run_umm.sh'))).mode & 0o777, 0o755);
  assert.equal((await fs.stat(path.join(f.profileDir, 'notes.txt'))).mode & 0o777, 0o644);
});

const isLinux = process.platform === 'linux';
const textOf = (response) => response.content.map((c) => c.text).join('\n');
const launch = (t, args) => cancelAtEnd(t, (signal) => handleToolCall({ params: { name: 'launch_game', arguments: args } }, { signal }));
const noGame = () => setProcReader(fakeProcReader({}));

function clearLaunch() {
  setLaunchResolver();
  setProcReader(null);
  process.env.BROFORCE_LAUNCH_CMD = NO_OP_LAUNCH_CMD;
  process.env.UNITY_INSPECTOR_PORT = NO_LISTENER_PORT;
  unityClient.disconnect();
  unityClient.pointAt({ port: Number(NO_LISTENER_PORT) });
  configureLaunchTiming({ steamStartMs: 120000, startConfirmMs: 15000, startStableMs: 2000, startPollMs: 500, vanillaExitWaitMs: 45000, wineserverExitMs: 10000, wineserverPollMs: 250 });
}

// Only for a test whose reply comes when the cold-start budget runs out, since a game it waits for may start later than this
const startBudgetRunsOut = () => configureLaunchTiming({ steamStartMs: 800, startConfirmMs: 100 });

async function stubSteam(t, script, options = {}) {
  const f = await fixture(options);
  const root = path.join(f.home, 'steam-root');
  await write(path.join(root, 'steam.sh'), `#!/bin/sh\n${typeof script === 'function' ? script(f) : script}\n`);
  await fs.chmod(path.join(root, 'steam.sh'), 0o755);
  const lookups = { ...f.lookups, onPath: async () => false, steamRoots: () => [root], ...options.lookups };
  setLaunchResolver((requested, _env, platform, config) => resolveLaunchCommand(requested, {}, 'linux', config, lookups));
  delete process.env.BROFORCE_LAUNCH_CMD;
  configureLaunchTiming({ steamStartMs: 120000, startConfirmMs: 15000, startStableMs: 150, startPollMs: 50, vanillaExitWaitMs: 60000 });
  t.after(clearLaunch);
  return { ...f, steamSh: path.join(root, 'steam.sh') };
}

function watchedSpawns(t) {
  const seen = { exited: false, child: null };
  setCommandSpawner((command, args, options) => {
    seen.child = spawn(command, args, options);
    seen.child.once('exit', () => { seen.exited = true; });
    return seen.child;
  });
  t.after(() => {
    setCommandSpawner();
    if (!seen.exited) seen.child?.kill();
  });
  return seen;
}

// The game is up once the launch's script wrote the marker; a look after the spawn waits for it, since a loaded host starts sh late
const gameOnceLaunched = (t, marker) => {
  const before = lastSpawnOptions();
  setProcReader(conditionalProcReader({}, {
    when: async () => {
      if (lastSpawnOptions() === before) return false;
      await until(() => existsSync(marker), t).catch(() => {});
      return existsSync(marker);
    },
    extra: { 801: { comm: LINUX_GAME_COMM, cwd: '/home/x/.steam/Broforce', startTicks: 200 } },
  }));
};

test('a vanilla launch through a Steam that never exits is confirmed by the game\'s process, not by its exit', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `never-exits-${++counter}`);
  await stubSteam(t, `: > '${marker}'\nexec sleep 15`);
  const steam = watchedSpawns(t);
  gameOnceLaunched(t, marker);

  const payload = JSON.parse(textOf(await launch(t, { vanilla: true })));
  const exitedBeforeReply = steam.exited;

  assert.equal(payload.success, true, payload.message);
  assert.equal(payload.vanilla, true);
  assert.match(payload.message, /without mods/);
  assert.doesNotMatch(payload.message, /still running/);
  assert.match(payload.launchCommand, /-applaunch 274190 --doorstop-enabled false$/);
  assert.equal(exitedBeforeReply, false, 'the launch waited for the launch command\'s exit');
});

test('a vanilla launch through Steam that leaves no game is no-process after the cold-start budget, naming the likely causes', { timeout: 30000, skip: !isLinux }, async (t) => {
  await stubSteam(t, 'exit 0', { gameFiles: { 'Broforce.exe': '' } });
  startBudgetRunsOut();
  noGame();

  const started = Date.now();
  const payload = JSON.parse(textOf(await launch(t, { vanilla: true })));

  assert.equal(payload.success, false, payload.message);
  assert.equal(payload.state, 'no-process');
  assert.equal(payload.vanilla, true);
  assert.ok(Date.now() - started >= 800, 'the cold-start budget, not the 100ms confirmation');
  assert.match(payload.message, /0\.8s later/);
  assert.match(payload.message, /Allow game launch\?/);
  assert.match(payload.message, /under Proton, Broforce's Steam Launch Options must be empty/);
  assert.doesNotMatch(payload.message, /exited cleanly/);
});

test('a canceled vanilla launch through Steam stops waiting out the cold-start budget', { timeout: 30000, skip: !isLinux }, async (t) => {
  const spawned = path.join(scratch, `steam-canceled-${++counter}`);
  await stubSteam(t, `: > '${spawned}'\nexit 0`);
  noGame();
  const controller = new AbortController();

  const pending = handleToolCall({ params: { name: 'launch_game', arguments: { vanilla: true } } }, { signal: controller.signal });
  t.after(() => {
    controller.abort();
    return pending;
  });
  await until(() => existsSync(spawned), t, pending);
  controller.abort();
  const response = await pending;

  assert.equal(response.isError, true, textOf(response));
  assert.match(textOf(response), /launch_game was canceled/);
});

test('a Steam executable that exits non-zero ends a vanilla launch\'s wait as launcher-failed', { timeout: 30000, skip: !isLinux }, async (t) => {
  await stubSteam(t, 'sleep 0.1\nexit 9');
  const steam = watchedSpawns(t);
  let looksAfterExit = 0;
  setProcReader({
    ...fakeProcReader({}),
    async pids() {
      if (steam.exited) looksAfterExit++;
      return [];
    },
  });

  const payload = JSON.parse(textOf(await launch(t, { vanilla: true })));

  assert.equal(payload.success, false);
  assert.equal(payload.state, 'launcher-failed');
  assert.match(payload.message, /exited with status 9/);
  // A look already under way at the exit may finish; the one after it is where the wait must have ended
  assert.ok(looksAfterExit <= 1, `the wait looked for the game ${looksAfterExit} times after the command failed`);
});

test('a Steam executable that exits non-zero ends a modded launch\'s poll as launcher-failed', { timeout: 30000, skip: !isLinux }, async (t) => {
  await stubSteam(t, "printf 'steam: client chatter\\n' >&2\nexit 3");
  noGame();

  const payload = JSON.parse(textOf(await launch(t, {})));

  assert.equal(payload.state, 'launcher-failed', payload.message);
  assert.match(payload.message, /exited with status 3/);
  assert.doesNotMatch(payload.message, /Allow game launch/);
  // The Steam executable may become the Steam client, so its stderr is never read
  assert.equal(lastSpawnOptions().stdio, 'ignore');
  assert.equal(lastSpawnOptions().drainPid, null);
  assert.doesNotMatch(payload.message, /error output|client chatter/);
});

test('a modded launch through a Steam that never exits is ready when the inspector answers, its scripts already executable at the spawn', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `modded-${++counter}`);
  const mode = path.join(scratch, `modded-mode-${counter}`);
  const f = await stubSteam(t, (fixed) => `stat -c %a '${path.join(fixed.profileDir, 'run_umm.sh')}' > '${mode}'\n: > '${marker}'\nexec sleep 5`);
  await write(path.join(f.profileDir, 'run_umm.sh'), '#!/bin/sh\n');
  await fs.chmod(path.join(f.profileDir, 'run_umm.sh'), 0o644);
  // Undelayed, a chmod moved after the spawn still beats sh starting up
  const realChmod = fs.chmod;
  t.mock.method(fs, 'chmod', async (...args) => {
    await new Promise((done) => setTimeout(done, 300));
    return realChmod(...args);
  });
  gameOnceLaunched(t, marker);
  // Nothing answers before the spawn; after it the poll's first attempt can come before Steam's script has run, so the game answers that attempt once the script has
  const before = lastSpawnOptions();
  const game = await startStubServer((request, socket) => {
    if (lastSpawnOptions() === before) socket.destroy();
    else until(() => existsSync(marker), t).then(() => reply(socket, request.id, {}), () => socket.destroy());
  });
  process.env.UNITY_INSPECTOR_PORT = String(game.port);
  t.after(() => game.close());

  const payload = JSON.parse(textOf(await launch(t, { launchArgs: '-x' })));

  assert.equal(payload.success, true, payload.message);
  assert.ok(payload.launchCommand.endsWith(`--doorstop-target-assembly ${f.preloader} --r2profile Default -x`), payload.launchCommand);
  assert.equal((await fs.readFile(mode, 'utf8')).trim(), '755', 'what the script saw when Steam ran');
});

test('a modded launch through Steam that leaves no process polls the cold-start budget and names the likely causes', { timeout: 30000, skip: !isLinux }, async (t) => {
  await stubSteam(t, 'exit 0');
  startBudgetRunsOut();
  noGame();

  const payload = JSON.parse(textOf(await launch(t, {})));

  assert.equal(payload.state, 'no-process', payload.message);
  assert.match(payload.message, /Allow game launch\?/);
  assert.match(payload.message, /Steam Launch Options must run r2modman's linux_wrapper\.sh before %command%/);
  assert.doesNotMatch(payload.message, /the launch command exited without leaving a game running/);
});

test('a Steam launch that leaves no process with no Broforce in any library read names the missing game and BROFORCE_LAUNCH_CMD', { timeout: 30000, skip: !isLinux }, async (t) => {
  const library = path.join(scratch, `empty-library-${++counter}`);
  await stubSteam(t, 'exit 0', { lookups: { findSteamGame: async () => ({ gamePath: null, protonPrefix: null, steamapps: null, searched: [library] }) } });
  startBudgetRunsOut();
  noGame();

  const payload = JSON.parse(textOf(await launch(t, {})));

  assert.equal(payload.state, 'no-process', payload.message);
  assert.ok(payload.message.includes(`Broforce is not in any Steam library this server read (${library})`), payload.message);
  assert.match(payload.message, /a game installed outside Steam is launched by setting BROFORCE_LAUNCH_CMD/);
  assert.match(payload.message, /Allow game launch\?/);
});

test('a modded launch through Steam whose game runs with nothing listening names only the Launch Options', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `no-mod-${++counter}`);
  await stubSteam(t, `: > '${marker}'`);
  startBudgetRunsOut();
  gameOnceLaunched(t, marker);

  const payload = JSON.parse(textOf(await launch(t, {})));

  assert.equal(payload.state, 'connection-refused', payload.message);
  assert.match(payload.message, /Steam Launch Options must run r2modman's linux_wrapper\.sh before %command%/);
  assert.doesNotMatch(payload.message, /Allow game launch/, 'the game is up, so nothing held it back');
  assert.match(payload.message, /wait_for_game/);
});

test('a modded launch through Steam whose port never answers blames neither the confirmation nor the Launch Options', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `silent-${++counter}`);
  await stubSteam(t, `: > '${marker}'`);
  startBudgetRunsOut();
  gameOnceLaunched(t, marker);
  const game = await startStubServer((request, socket) => {
    if (!existsSync(marker)) socket.destroy();
    else setTimeout(() => socket.destroy(), 10);
  });
  process.env.UNITY_INSPECTOR_PORT = String(game.port);
  t.after(() => game.close());

  const payload = JSON.parse(textOf(await launch(t, {})));

  assert.equal(payload.state, 'connection-dropped', payload.message);
  assert.doesNotMatch(payload.message, /Allow game launch|Launch Options|Likely causes/);
});

test('a vanilla launch with nothing to switch off is polled as modded and says it ignored --vanilla', { timeout: 30000, skip: !isLinux }, async (t) => {
  await stubSteam(t, 'exit 0', { profile: null });
  startBudgetRunsOut();
  noGame();

  const payload = JSON.parse(textOf(await launch(t, { vanilla: true })));

  assert.notEqual(payload.vanilla, true);
  assert.equal(payload.state, 'no-process', payload.message);
  assert.match(payload.note, /Ignored launch arguments --vanilla — no r2modman profile/);
});

test('the Proton override is written, and a prefix with none yet reaches the reply as a note', { timeout: 30000, skip: !isLinux }, async (t) => {
  const f = await stubSteam(t, 'exit 0', { gameFiles: { 'Broforce.exe': '' } });
  startBudgetRunsOut();
  noGame();
  const payload = JSON.parse(textOf(await launch(t, {})));
  assert.match(payload.note, /No Proton prefix holds a user\.reg yet/);

  const userReg = path.join(f.steamapps, 'compatdata/274190/pfx/user.reg');
  await write(userReg, USER_REG + OVERRIDES);
  const second = JSON.parse(textOf(await launch(t, {})));
  assert.equal(second.note, undefined);
  assert.ok((await fs.readFile(userReg, 'utf8')).includes('"winhttp"="native,builtin"'));
});

test('a launch waits for the prefix\'s wineserver before it writes, and past the bound says the override may be lost', { timeout: 30000, skip: !isLinux }, async (t) => {
  const copy = path.join(scratch, `user-reg-held-${++counter}`);
  const f = await stubSteam(t, (fixed) => `cp '${path.join(fixed.steamapps, 'compatdata/274190/pfx/user.reg')}' '${copy}'\nexit 0`, { gameFiles: { 'Broforce.exe': '' } });
  startBudgetRunsOut();
  const userReg = path.join(f.steamapps, 'compatdata/274190/pfx/user.reg');
  await write(userReg, USER_REG + OVERRIDES);
  setProcReader(fakeProcReader({ 900: WINESERVER(`${path.dirname(userReg)}/`) }));
  configureLaunchTiming({ wineserverExitMs: 300, wineserverPollMs: 20 });

  const started = Date.now();
  const payload = JSON.parse(textOf(await launch(t, {})));

  assert.ok(Date.now() - started >= 300);
  assert.match(payload.note, /still held the Proton prefix/);
  assert.match(payload.note, /may be lost/);
  assert.ok((await fs.readFile(copy, 'utf8')).includes('"winhttp"="native,builtin"'), 'written anyway');
});

test('a refused launch names its own settings, once, and stops nothing', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `not-run-${++counter}`);
  const f = await stubSteam(t, `: > '${marker}'`);
  noGame();
  const lookups = { ...f.lookups, onPath: async () => false, steamRoots: () => [path.dirname(f.steamSh)] };
  setLaunchResolver((requested, _env, platform, config) =>
    resolveLaunchCommand(requested, { BROFORCE_PROFILE: 'Absent' }, 'linux', config, lookups));

  const response = await launch(t, {});

  assert.equal(response.isError, true, textOf(response));
  assert.match(textOf(response), /BROFORCE_PROFILE/);
  assert.doesNotMatch(textOf(response), /BROFORCE_LAUNCH_CMD should hold/);
  assert.equal(existsSync(marker), false);
});

test('a profile in both r2modman folders launches nothing through launch_game', { timeout: 30000, skip: !isLinux }, async (t) => {
  for (const env of [{}, { BROFORCE_PROFILE: 'Default' }]) {
    const marker = path.join(scratch, `both-${++counter}`);
    const f = await stubSteam(t, `: > '${marker}'`, { flatpakProfile: 'Default' });
    noGame();
    const lookups = { ...f.lookups, onPath: async () => false, steamRoots: () => [path.dirname(f.steamSh)] };
    setLaunchResolver((requested, _env, platform, config) => resolveLaunchCommand(requested, env, 'linux', config, lookups));

    const response = await launch(t, { launchArgs: '' });

    assert.equal(response.isError, true, textOf(response));
    assert.ok(textOf(response).includes(f.preloader) && textOf(response).includes(f.flatpakPreloader), textOf(response));
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(path.join(f.flatpakRoot, 'wrapper_args.txt')), false);
  }
});

test('a preparation that fails launches nothing and is a tool error', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `prep-${++counter}`);
  const f = await stubSteam(t, `: > '${marker}'`);
  noGame();
  const lookups = { ...f.lookups, onPath: async () => false, steamRoots: () => [path.dirname(f.steamSh)] };
  setLaunchResolver(async (requested, _env, platform, config) => {
    const resolved = await resolveLaunchCommand(requested, {}, 'linux', config, lookups);
    return { ...resolved, prepare: { scriptsDir: path.join(scratch, 'no-such-profile') } };
  });

  const response = await launch(t, {});

  assert.equal(response.isError, true, textOf(response));
  assert.match(textOf(response), /Could not prepare the Steam launch/);
  assert.match(textOf(response), /nothing was stopped/);
  assert.equal(existsSync(marker), false);
});

async function stubFlatpak(t, script, options = {}) {
  const f = await fixture({ profile: null, flatpakProfile: 'Default', ...options });
  const command = path.join(f.home, 'xdg-open');
  const file = path.join(f.flatpakRoot, 'wrapper_args.txt');
  await write(command, `#!/bin/sh\n${typeof script === 'function' ? script({ ...f, file }) : script}\n`);
  await fs.chmod(command, 0o755);
  setLaunchResolver(async (requested, _env, platform, config) =>
    ({ ...await resolveLaunchCommand(requested, {}, 'linux', config, f.lookups), command, args: [] }));
  delete process.env.BROFORCE_LAUNCH_CMD;
  configureLaunchTiming({ steamStartMs: 120000, startConfirmMs: 15000, startStableMs: 150, startPollMs: 50, vanillaExitWaitMs: 60000 });
  t.after(clearLaunch);
  return { ...f, file };
}

test('a Flatpak launch Steam never read is withdrawn: wrapper_args.txt blanked, and the no-process reply says so and names web_start_wrapper.sh alone', { timeout: 30000, skip: !isLinux }, async (t) => {
  const f = await stubFlatpak(t, 'exit 0');
  startBudgetRunsOut();
  noGame();

  for (const vanilla of [false, true]) {
    const payload = JSON.parse(textOf(await launch(t, { vanilla, launchArgs: '-x "two words"' })));

    assert.equal(payload.state, 'no-process', payload.message);
    assert.equal(payload.launchCommand, 'xdg-open steam://run/274190/');
    assert.match(payload.message, new RegExp(`the ${vanilla ? 'vanilla' : 'modded'} launch arguments, so they were withdrawn`));
    assert.ok(payload.message.includes(`withdrawn from ${f.file}`), payload.message);
    assert.match(payload.message, /Launch again\./);
    assert.ok(payload.message.includes(`Steam Launch Options must run "${path.join(f.flatpakRoot, 'web_start_wrapper.sh')}" before %command%, as r2modman's setup screen gives them`), payload.message);
    assert.doesNotMatch(payload.message, /only with/);
    assert.doesNotMatch(payload.message, /Allow game launch/);
    assert.equal(payload.note, undefined, 'nothing was ignored');
    assert.equal(await fs.readFile(f.file, 'utf8'), '');
  }
});

test('a Flatpak launch whose wrapper read the file leaves it alone: with the game up and nothing listening it names web_start_wrapper.sh', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `flatpak-read-${++counter}`);
  const f = await stubFlatpak(t, (fixed) => `echo '' > '${fixed.file}'\n: > '${marker}'`);
  startBudgetRunsOut();
  gameOnceLaunched(t, marker);

  const payload = JSON.parse(textOf(await launch(t, {})));

  assert.equal(payload.state, 'connection-refused', payload.message);
  assert.ok(payload.message.includes(`Steam Launch Options must run "${path.join(f.flatpakRoot, 'web_start_wrapper.sh')}" before %command%, as r2modman's setup screen gives them`), payload.message);
    assert.doesNotMatch(payload.message, /only with/);
  assert.doesNotMatch(payload.message, /withdrawn|Allow game launch/);
  assert.equal(await fs.readFile(f.file, 'utf8'), '\n');

  await fs.rm(marker);
  noGame();
  const gone = JSON.parse(textOf(await launch(t, {})));
  assert.equal(gone.state, 'no-process', gone.message);
  assert.doesNotMatch(gone.message, /withdrawn/, 'the wrapper had read the arguments, so the game did start with them');
  assert.equal(await fs.readFile(f.file, 'utf8'), '\n');
});

test('a canceled Flatpak launch withdraws the arguments Steam never read', { timeout: 30000, skip: !isLinux }, async (t) => {
  const spawned = path.join(scratch, `flatpak-canceled-${++counter}`);
  const f = await stubFlatpak(t, `: > '${spawned}'\nexit 0`);
  noGame();
  const controller = new AbortController();

  const pending = handleToolCall({ params: { name: 'launch_game', arguments: {} } }, { signal: controller.signal });
  t.after(() => {
    controller.abort();
    return pending;
  });
  await until(() => existsSync(spawned), t, pending);
  controller.abort();
  const response = await pending;

  assert.equal(response.isError, true, textOf(response));
  assert.match(textOf(response), /was canceled/);
  assert.equal(await fs.readFile(f.file, 'utf8'), '');
});

test('a wrapper_args.txt write that fails launches nothing and names the file', { timeout: 30000, skip: !isLinux }, async (t) => {
  const marker = path.join(scratch, `flatpak-unwritten-${++counter}`);
  const f = await stubFlatpak(t, `: > '${marker}'`);
  noGame();
  const realWriteFile = fs.writeFile;
  t.mock.method(fs, 'writeFile', async (file, ...rest) => {
    if (file === f.file) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return realWriteFile(file, ...rest);
  });

  const response = await launch(t, {});

  assert.equal(response.isError, true, textOf(response));
  assert.ok(textOf(response).includes(`Could not write the launch arguments to ${f.file}: EACCES`), textOf(response));
  assert.match(textOf(response), /Nothing was launched\./);
  assert.equal(existsSync(marker), false);
});

test('--vanilla in launchArgs travels as the vanilla option, turned into the path\'s own spelling', async () => {
  const f = await fixture();
  const composed = composeExtraLaunchArgs({ launchArgs: '-x --vanilla -- --vanilla' });
  assert.deepEqual(composed, { vanilla: true, extraArgs: ['-x', '--', '--vanilla'] });

  const launch = await resolve(composed, { lookups: f.lookups });
  assert.deepEqual(applaunchArgs(launch), ['--doorstop-enabled', 'false', '-x', '--', '--vanilla']);
});
