import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const psScripts = [
    'build/build-windows-candidate.ps1',
    'build/verify-windows-signatures.ps1',
    'build/get-windows-electron.ps1'
];

function runPs51(args) {
    const result = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args],
        { cwd: repoRoot, encoding: 'utf8', windowsHide: true, timeout: 12000 }
    );
    if (result.error) throw result.error;
    return result;
}

function runPs51Script(scriptText) {
    const encoded = Buffer.from(scriptText, 'utf16le').toString('base64');
    return runPs51(['-EncodedCommand', encoded]);
}

test('PowerShell 5.1 AST parse succeeds and no build/*.ps1 uses bare $IsWindows', { skip: process.platform !== 'win32', timeout: 15000 }, () => {
    for (const rel of psScripts) {
        const full = path.join(repoRoot, rel);
        const source = readFileSync(full, 'utf8');
        assert.doesNotMatch(source, /\$IsWindows\b/, `${rel} must not rely on PS 6+ $IsWindows`);
        const check = runPs51Script(`
            $errors = $null
            $tokens = $null
            [void][System.Management.Automation.Language.Parser]::ParseFile('${full.replaceAll("'", "''")}', [ref]$tokens, [ref]$errors)
            if ($errors.Count -gt 0) {
                $errors | ForEach-Object { Write-Error $_.ToString() }
                exit 1
            }
        `);
        assert.equal(check.status, 0, `${rel} AST parse failed:\n${check.stderr}`);
    }
});

test('get-windows-electron.ps1 parses lockfile and checksums in PowerShell 5.1 under strict mode', { skip: process.platform !== 'win32', timeout: 15000 }, t => {
    const lock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
    const version = lock.packages['node_modules/electron'].version;
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'ac-ps-electron-'));
    t.after(() => rmSync(tempDir, { recursive: true, force: true }));
    writeFileSync(path.join(tempDir, `electron-v${version}-win32-x64.zip`), 'not-a-real-zip');

    const res = runPs51(['-File', path.join(repoRoot, 'build/get-windows-electron.ps1'), '-OutputDirectory', tempDir]);
    assert.notEqual(res.status, 0);
    assert.match(`${res.stdout}\n${res.stderr}`, /Official Windows x64 Electron archive checksum mismatch\./);
});

test('verify-windows-signatures.ps1 runs on PowerShell 5.1 without $IsWindows failure', { skip: process.platform !== 'win32', timeout: 15000 }, () => {
    const script = path.join(repoRoot, 'build/verify-windows-signatures.ps1');
    const badFp = runPs51(['-File', script, '-Files', path.join(repoRoot, 'package.json'), '-SignerSha256', 'bad']);
    assert.notEqual(badFp.status, 0);
    assert.match(`${badFp.stdout}\n${badFp.stderr}`, /Set the approved code-signing certificate SHA-256 fingerprint\./);

    const unsigned = runPs51(['-File', script, '-Files', path.join(repoRoot, 'package.json'), '-SignerSha256', '0'.repeat(64)]);
    assert.notEqual(unsigned.status, 0);
    assert.match(`${unsigned.stdout}\n${unsigned.stderr}`, /Expected valid, embedded, timestamped Authenticode on package\.json/);
});

test('build-windows-candidate.ps1 passes OS check and validates directories in PowerShell 5.1', { skip: process.platform !== 'win32', timeout: 15000 }, t => {
    const script = path.join(repoRoot, 'build/build-windows-candidate.ps1');
    const existingDir = mkdtempSync(path.join(os.tmpdir(), 'ac-ps-cand-'));
    t.after(() => rmSync(existingDir, { recursive: true, force: true }));

    const existsRes = runPs51(['-File', script, '-OutputDirectory', existingDir]);
    assert.notEqual(existsRes.status, 0);
    assert.match(`${existsRes.stdout}\n${existsRes.stderr}`, /Use a fresh output directory\./);

    const freshDir = path.join(existingDir, 'fresh-out');
    const missing7z = runPs51(['-File', script, '-OutputDirectory', freshDir, '-SevenZip', path.join(existingDir, 'missing-7z.exe')]);
    assert.notEqual(missing7z.status, 0);
    assert.match(`${missing7z.stdout}\n${missing7z.stderr}`, /Set SevenZip to its installed executable\./);
});

test('build-windows-candidate.ps1 JSON helper supports mutable Hashtables and BOM-free UTF-8 in PowerShell 5.1', { skip: process.platform !== 'win32', timeout: 15000 }, t => {
    const source = readFileSync(path.join(repoRoot, 'build/build-windows-candidate.ps1'), 'utf8');
    const match = source.match(/function ConvertFrom-JsonHashtable[\s\S]*?\r?\n\}/);
    assert.ok(match, 'build-windows-candidate.ps1 must define ConvertFrom-JsonHashtable');

    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'ac-ps-json-'));
    t.after(() => rmSync(tempDir, { recursive: true, force: true }));
    const outFile = path.join(tempDir, 'out.json');

    const res = runPs51Script(`
        Set-StrictMode -Version Latest
        $ErrorActionPreference = 'Stop'
        ${match[0]}
        $pkg = ConvertFrom-JsonHashtable (Get-Content -LiteralPath '${path.join(repoRoot, 'package.json').replaceAll("'", "''")}' -Raw)
        $cfg = $pkg.build
        if ($cfg.portable.Contains('unpackDirName')) { throw 'unexpected unpackDirName' }
        $cfg.portable.artifactName = 'test.exe'
        $ev = ConvertFrom-JsonHashtable '{"application":"C:\\\\x.exe","native":[{"module":"m"}]}'
        $ev.Remove('application')
        $ev.source = 'abc'
        $text = ConvertTo-Json -InputObject $ev -Depth 32
        [System.IO.File]::WriteAllText('${outFile.replaceAll("'", "''")}', $text, [System.Text.UTF8Encoding]::new($false))
        Write-Output ("files=" + $cfg.files.Count)
    `);
    const expectedFiles = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).build.files.length;
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, new RegExp(`files=${expectedFiles}\\b`));
    const raw = readFileSync(outFile);
    assert.notEqual(raw[0], 0xef, 'JSON output must not start with UTF-8 BOM');
    const parsed = JSON.parse(raw.toString('utf8'));
    assert.equal(parsed.source, 'abc');
    assert.equal('application' in parsed, false);
    assert.deepEqual(parsed.native, [{ module: 'm' }]);
});

test('verify-windows-portable.cjs includes src/mobile and .json runtime files', { timeout: 10000 }, () => {
    const verifier = require('../build/verify-windows-portable.cjs');
    assert.deepEqual(verifier.APPLICATION_ROOTS, ['src/application', 'src/mobile', 'src/network']);
    const expected = verifier.expectedRuntimeFiles(repoRoot);
    for (const file of [
        'src/mobile/index.html',
        'src/mobile/app.js',
        'src/mobile/transport.js',
        'src/mobile/styles.css',
        'src/mobile/manifest.json',
        'src/application/release-notes.json',
        'src/application/main.js',
        'src/network/node.mjs'
    ]) {
        assert.ok(expected.includes(file), `expectedRuntimeFiles() missing ${file}`);
    }
    for (const file of expected) {
        assert.equal(file.split('/').some(seg => seg.startsWith('.')), false, `unexpected dotfile ${file}`);
    }
});

test('portable.nsi has valid LogicLib syntax and quotes ExecWait executable path', { timeout: 10000 }, () => {
    const nsi = readFileSync(path.join(repoRoot, 'build/portable.nsi'), 'utf8');
    const missingDollar = nsi.match(/(?<!\$)\{(?:if|elseif|else|endIf|do|loop|break)\b/gi) ?? [];
    assert.deepEqual(missingDollar, [], `LogicLib directives missing $: ${missingDollar.join(', ')}`);

    const ifCount = (nsi.match(/\$\{if\}/gi) ?? []).length;
    const endIfCount = (nsi.match(/\$\{endIf\}/gi) ?? []).length;
    assert.equal(ifCount, endIfCount, `unbalanced \${if} (${ifCount}) vs \${endIf} (${endIfCount})`);

    const doCount = (nsi.match(/\$\{do\}/gi) ?? []).length;
    const loopCount = (nsi.match(/\$\{loop\}/gi) ?? []).length;
    assert.equal(doCount, loopCount, `unbalanced \${do} (${doCount}) vs \${loop} (${loopCount})`);

    assert.match(nsi, /Exec\s+'"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}" \$R0'/);
    assert.match(nsi, /ExecWait\s+'"\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}" \$R0' \$0/);
});

test('portable-launcher.cjs STOCK_SHA256 matches installed app-builder-lib and hooks only portable builds', { timeout: 10000 }, async t => {
    const builderRequire = createRequire(require.resolve('electron-builder'));
    const libRequire = createRequire(builderRequire.resolve('app-builder-lib'));
    const nsisUtil = libRequire('app-builder-lib/out/targets/nsis/nsisUtil');
    const fsExtra = libRequire('fs-extra');
    const stockPath = path.join(nsisUtil.nsisTemplatesDir, 'portable.nsi');
    const actualStockSha = createHash('sha256').update(readFileSync(stockPath)).digest('hex');

    const launcherSource = readFileSync(path.join(repoRoot, 'build/portable-launcher.cjs'), 'utf8');
    const shaMatch = launcherSource.match(/STOCK_SHA256\s*=\s*'([a-f0-9]{64})'/);
    assert.ok(shaMatch, 'STOCK_SHA256 constant missing');
    assert.equal(shaMatch[1], actualStockSha, 'STOCK_SHA256 must match installed app-builder-lib portable.nsi');

    const originalReadFile = fsExtra.readFile;
    t.after(() => { fsExtra.readFile = originalReadFile; });

    const artifactBuildStarted = require('../build/portable-launcher.cjs');
    await artifactBuildStarted({ targetPresentableName: 'nsis' });
    assert.equal(fsExtra.readFile, originalReadFile, 'nsis target must not install portable hook');

    await artifactBuildStarted({ targetPresentableName: 'portable' });
    assert.notEqual(fsExtra.readFile, originalReadFile, 'portable target must wrap fsExtra.readFile');

    const custom = await fsExtra.readFile(stockPath, 'utf8');
    assert.equal(custom, readFileSync(path.join(repoRoot, 'build/portable.nsi'), 'utf8'));

    const pkgText = await fsExtra.readFile(path.join(repoRoot, 'package.json'), 'utf8');
    assert.equal(JSON.parse(pkgText).name, 'asscrack');
});
