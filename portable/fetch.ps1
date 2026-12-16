$ErrorActionPreference="Stop"
$assets = if ($env:AR_ASSET_DIR) { $env:AR_ASSET_DIR } else { $PSScriptRoot }
Set-Location -LiteralPath $assets
$repo = if ($env:AR_ASSET_REPO) { $env:AR_ASSET_REPO } else { "ReefRuan/AgentReflect" }
if (($env:PROCESSOR_ARCHITEW6432,$env:PROCESSOR_ARCHITECTURE -join ' ') -notmatch 'AMD64') { throw 'Windows x64 required' }
$file = 'versions\windows-x64.pin'
if ($env:AR_ASSET_DIR -and !(Test-Path $file)) { $file = 'windows-x64.pin' }
if (!(Test-Path $file)) { throw 'No Windows pin for this revision. Use a verified standalone ZIP.' }
$pin = (Get-Content $file -Raw).Trim()
if ($pin -cnotmatch '^(v[0-9][A-Za-z0-9.-]*) ([a-f0-9]{64})$') { throw 'Invalid release pin' }
$tag,$hash = $pin.Split(' ')
$cache = ".runtime-$hash"
if (!(Test-Path "$cache\Agent Reflect\start.cmd" -PathType Leaf)) {
    $tmp = New-Item -ItemType Directory -Path ('.tmp-' + [guid]::NewGuid())
    try {
        $name = 'AgentReflect-windows-x64.zip'
        gh release download $tag -R $repo -p $name -D $tmp.FullName
        if ($LASTEXITCODE) { throw 'Release download failed' }
        $zip = Join-Path $tmp.FullName $name
        $stream = [IO.File]::OpenRead($zip)
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $actual = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace("-","") }
        finally { $stream.Dispose(); $sha.Dispose() }
        if ($actual -ne $hash) { throw 'SHA256 mismatch' }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, "$tmp\tree")
        if (!(Test-Path "$tmp\tree\Agent Reflect\start.cmd" -PathType Leaf)) { throw 'Missing start.cmd' }
        [IO.Directory]::Move("$tmp\tree", (Join-Path $tmp.Parent.FullName $cache))
    } finally {
        Remove-Item -LiteralPath $tmp.FullName -Recurse -Force
    }
}
& ".\$cache\Agent Reflect\start.cmd" @args
exit $LASTEXITCODE
