param([Parameter(Mandatory)][string]$OutputDirectory)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function ConvertFrom-JsonHashtable([string]$Json) {
    if ($PSVersionTable.PSVersion.Major -ge 6) {
        return ($Json | ConvertFrom-Json -AsHashtable)
    }
    Add-Type -AssemblyName System.Web.Extensions
    $serializer = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $serializer.MaxJsonLength = [int]::MaxValue
    function Convert-Node($Value) {
        if ($Value -is [System.Collections.IDictionary]) {
            $ht = @{}
            foreach ($k in $Value.Keys) { $ht[$k] = Convert-Node $Value[$k] }
            return $ht
        }
        if ($Value -is [System.Collections.IEnumerable] -and -not ($Value -is [string])) {
            return ,@($Value | ForEach-Object { Convert-Node $_ })
        }
        return $Value
    }
    return Convert-Node ($serializer.DeserializeObject($Json))
}

$root = Split-Path $PSScriptRoot -Parent
$lock = ConvertFrom-JsonHashtable (Get-Content -LiteralPath (Join-Path $root 'package-lock.json') -Raw)
$electronEntry = $lock.packages['node_modules/electron']
$version = if ($null -ne $electronEntry -and $electronEntry.Contains('version')) { [string]$electronEntry.version } else { '' }
if ($version -notmatch '\A\d+\.\d+\.\d+\z') { throw 'Expected a pinned Electron release version.' }
$filename = "electron-v$version-win32-x64.zip"
$checksums = ConvertFrom-JsonHashtable (Get-Content -LiteralPath (Join-Path $root 'node_modules/electron/checksums.json') -Raw)
$expected = if ($checksums.Contains($filename)) { [string]$checksums[$filename] } else { '' }
if ($expected -notmatch '\A[0-9a-fA-F]{64}\z') { throw 'The locked Electron package lacks the official Windows x64 checksum.' }
[System.IO.Directory]::CreateDirectory($OutputDirectory) | Out-Null
$archive = Join-Path $OutputDirectory $filename
if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
    Invoke-WebRequest -Uri "https://github.com/electron/electron/releases/download/v$version/$filename" -OutFile $archive -TimeoutSec 180
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) { throw 'Official Windows x64 Electron archive checksum mismatch.' }
$archive
