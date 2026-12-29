$ErrorActionPreference = 'Stop'

$runtime = Join-Path $env:LOCALAPPDATA 'antares-pango-dlls'
$pangoDir = Join-Path $runtime 'bin'
$fcCacheDir = Join-Path $runtime 'fc-cache'
$required = 'bin/libpango-1.0-0.dll', 'bin/libharfbuzz-0.dll', 'bin/libharfbuzz-subset-0.dll', 'etc/fonts/fonts.conf'

if ($required | Where-Object { -not (Test-Path -LiteralPath (Join-Path $runtime $_) -PathType Leaf) }) {
    & C:\msys64\usr\bin\bash.exe -lc 'pacman -S mingw-w64-ucrt-x86_64-pango mingw-w64-ucrt-x86_64-harfbuzz --noconfirm --needed'
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
    New-Item -ItemType Directory -Force -Path $pangoDir | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $runtime 'etc') | Out-Null
    Copy-Item -Path 'C:\msys64\ucrt64\bin\*.dll' -Destination $pangoDir -Force
    Copy-Item -LiteralPath 'C:\msys64\ucrt64\etc\fonts' -Destination (Join-Path $runtime 'etc') -Recurse -Force
}

New-Item -ItemType Directory -Force -Path $fcCacheDir | Out-Null
$pangoDir | Out-File -LiteralPath $env:GITHUB_PATH -Append
"WEASYPRINT_DLL_DIRECTORIES=$pangoDir" | Out-File -LiteralPath $env:GITHUB_ENV -Append
"FONTCONFIG_CACHE=$fcCacheDir" | Out-File -LiteralPath $env:GITHUB_ENV -Append

$env:WEASYPRINT_DLL_DIRECTORIES = $pangoDir
$env:Path = "$pangoDir;$env:Path"
$env:FONTCONFIG_CACHE = $fcCacheDir
uv run --project . --locked --extra dev python -c "from weasyprint import HTML; from weasyprint.text.ffi import harfbuzz_subset; assert harfbuzz_subset is not None; pdf = HTML(string='<p>Pango CI smoke</p>').write_pdf(); assert pdf.startswith(b'%PDF-')"
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
