export function judgeIdentity({ launch, failedOutput = null, receipt = null, records = new Map(), composition = [], folderHashes = {}, manifests = {}, loaded = null, loadedError = null }) {
  const mismatches = [];
  const unknown = [];
  const mismatch = (role, file, problem) => mismatches.push({ role: role ?? null, file, problem });
  const receiptEntries = receipt?.entries ?? [];
  const views = receiptEntries.map(entry => ({
    kind: entry.kind,
    name: entry.name,
    source: entry.source,
    role: entry.role ?? null,
    record: entry.record ?? null,
    masked: entry.masked === true,
    dlls: (entry.dlls ?? []).map(dll => ({ path: dll.path, sha256: dll.sha256, mvid: dll.mvid ?? null, covered: false, expected: null, loaded: null })),
  }));
  const result = () => {
    const assemblies = loaded?.assemblies ?? [];
    for (const view of views) {
      for (const dll of view.dlls) {
        const found = assemblies.find(a => a.kind === view.kind && a.folder === view.name && a.path === dll.path);
        if (found) dll.loaded = { via: found.via, location: found.location, mvid: found.mvid ?? null, sha256: found.sha256 ?? null };
      }
    }
    const identity = mismatches.length ? 'mismatch' : unknown.length ? 'unknown' : 'ok';
    return { launch, identity, reason: identity === 'unknown' ? [...new Set(unknown)].join('; ') : null, mismatches, entries: views };
  };
  const compareSets = (view, expected, from, side) => {
    const file = dll => `${view.kind}/${view.name}/${dll}`;
    for (const dll of view.dlls) {
      const want = expected.get(dll.path);
      if (!want) {
        mismatch(view.role, file(dll.path), `composed, but ${side} lacks it`);
        continue;
      }
      dll.expected = { sha256: want.sha256, mvid: want.mvid, from };
      if (dll.sha256 !== want.sha256) mismatch(view.role, file(dll.path), `sha256 ${dll.sha256} composed, ${want.sha256} in ${side}`);
      if (from === 'record' && dll.mvid !== want.mvid) mismatch(view.role, file(dll.path), `MVID ${dll.mvid} composed, ${want.mvid} in ${side}`);
    }
    for (const dll of expected.keys()) {
      if (!view.dlls.some(d => d.path === dll)) mismatch(view.role, file(dll), `not composed, but ${side} lists it`);
    }
  };

  if (failedOutput != null) {
    for (const line of String(failedOutput).split('\n')) {
      const match = /^\s*record mismatch: (\S+) (.+?)\s*$/.exec(line);
      if (match) mismatch(match[1], match[2], 'the launcher refused it at compose, as a record mismatch');
    }
    if (mismatches.length === 0) {
      const last = String(failedOutput).split('\n').map(line => line.trim()).filter(Boolean).pop();
      unknown.push(last ? `the launch failed: ${last}` : 'the launch failed');
      if (receipt?.error) unknown.push(`the receipt could not be used: ${receipt.error}`);
    }
    return result();
  }
  if (receipt == null || receipt.error) {
    unknown.push(receipt?.error ? `the receipt could not be used: ${receipt.error}` : 'the launch wrote no receipt');
    return result();
  }

  for (const view of views) {
    if (view.record === null) continue;
    const record = records.get(view.record);
    if (!record || record.error) {
      unknown.push(`the record ${view.record} could not be read${record?.error ? `: ${record.error}` : ''}`);
      continue;
    }
    const item = (Array.isArray(record.mods) ? record.mods : []).find(mod => mod?.kind === view.kind && mod?.folder === view.name);
    if (!item) {
      mismatch(view.role, `${view.kind}/${view.name}`, `its record ${view.record} has no ${view.kind}/${view.name} mod`);
      continue;
    }
    const expected = new Map();
    for (const recorded of item.files ?? []) {
      if (/\.dll$/i.test(recorded.path)) expected.set(recorded.path, { sha256: recorded.sha256, mvid: recorded.mvid ?? null });
    }
    compareSets(view, expected, 'record', 'its record');
  }

  for (const entry of composition) {
    const slash = entry.into.indexOf('/');
    const kind = entry.into.slice(0, slash);
    const name = entry.into.slice(slash + 1);
    const masked = entry.mask === true;
    const view = views.find(v => v.kind === kind && v.name === name && v.role === entry.role && v.masked === masked);
    if (!view) {
      mismatch(entry.role, entry.into, masked ? 'not composed: the receipt has no masked entry for it' : 'not composed: the receipt has no entry for it');
      continue;
    }
    if (masked || entry.record != null || kind === 'Config') continue;
    const hashes = folderHashes[entry.folder];
    if (!hashes || typeof hashes.error === 'string') {
      unknown.push(`the DLLs of ${entry.folder} could not be hashed${hashes?.error ? `: ${hashes.error}` : ''}`);
      continue;
    }
    compareSets(view, new Map(Object.entries(hashes).map(([dll, sha256]) => [dll, { sha256, mvid: null }])), 'folder', 'its folder');
  }

  if (loaded == null) {
    unknown.push(`the in-game read failed${loadedError ? `: ${loadedError}` : ''}`);
    return result();
  }
  const assemblies = loaded.assemblies ?? [];
  const modEntries = loaded.modEntries ?? [];
  for (const view of views) {
    if (view.masked || view.role === null) continue;
    let covered;
    let modEntry = null;
    if (view.kind === 'Mods') {
      modEntry = modEntries.find(mod => mod.folder === view.name) ?? null;
      if (!modEntry) {
        mismatch(view.role, `Mods/${view.name}`, 'Unity Mod Manager lists no mod in it');
        continue;
      }
      const prefix = `Mods/${view.name}`;
      const within = String(modEntry.path ?? '').startsWith(`${prefix}/`) ? modEntry.path.slice(prefix.length + 1) : '';
      const main = [within, String(modEntry.assemblyName ?? '').replace(/\\/g, '/')].filter(Boolean).join('/');
      if (!view.dlls.some(dll => dll.path === main)) {
        mismatch(view.role, `Mods/${view.name}/${main}`, `its main assembly is not composed in ${modEntry.id}'s folder`);
        continue;
      }
      covered = [main];
    } else if (view.kind === 'BroMaker_Storage') {
      covered = manifests[`BroMaker_Storage/${view.name}`];
      if (!Array.isArray(covered)) {
        unknown.push(`the manifests of BroMaker_Storage/${view.name} could not be read${covered?.error ? `: ${covered.error}` : ''}`);
        continue;
      }
      for (const p of covered) {
        if (!view.dlls.some(dll => dll.path === p)) mismatch(view.role, `BroMaker_Storage/${view.name}/${p}`, 'listed in its manifest but not composed');
      }
    } else {
      continue;
    }
    for (const dll of view.dlls) {
      if (!covered.includes(dll.path) || dll.mvid === null) continue;
      dll.covered = true;
      if (assemblies.some(a => a.kind === view.kind && a.folder === view.name && a.path === dll.path)) continue;
      let problem = 'not loaded';
      if (modEntry?.error) problem += `: Unity Mod Manager reports an error loading ${modEntry.id}`;
      else if (modEntry && !modEntry.enabled) problem += ": disabled in Unity Mod Manager's settings";
      mismatch(view.role, `${view.kind}/${view.name}/${dll.path}`, problem);
    }
  }

  for (const assembly of assemblies) {
    const file = `${assembly.kind}/${assembly.folder}/${assembly.path}`;
    const owners = views.filter(v => v.kind === assembly.kind && v.name === assembly.folder);
    const owner = owners.find(v => !v.masked);
    if (!owner) {
      const mask = owners.find(v => v.masked);
      mismatch(mask?.role ?? null, file, `loaded from ${assembly.location}, ${mask ? 'a masked folder' : 'a folder the receipt does not compose'}`);
      continue;
    }
    const dll = owner.dlls.find(d => d.path === assembly.path);
    if (!dll) {
      mismatch(owner.role, file, `loaded from ${assembly.location}, a DLL the receipt does not list`);
      continue;
    }
    if (assembly.mvid !== dll.mvid) mismatch(owner.role, file, `MVID ${assembly.mvid} loaded from ${assembly.location}, ${dll.mvid} composed`);
    if (assembly.via === 'bytes') continue;
    if (assembly.error) unknown.push(`the loaded ${file} could not be read: ${assembly.error}`);
    else if (assembly.sha256 !== dll.sha256) mismatch(owner.role, file, `sha256 ${assembly.sha256} loaded from ${assembly.location}, ${dll.sha256} composed`);
  }
  return result();
}
