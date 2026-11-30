$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$config = Join-Path $PSScriptRoot '../.gitleaks.toml'
$sandbox = [IO.Directory]::CreateTempSubdirectory('antares-gitleaks-').FullName

Push-Location $sandbox
try {
    git init --quiet
    git config --local core.hooksPath (Join-Path $sandbox 'hooks')
    git -c user.name=Test -c user.email=test@example.invalid commit --quiet --allow-empty -m Base
    $base = git rev-parse HEAD
    $fixturePath = 'tests/test-app-log.js'
    New-Item -ItemType Directory tests | Out-Null
    $prefix = 'AIza' + '0123456789abcdefghijklmnopqrstuvwx'
    Set-Content $fixturePath "const fixture = '${prefix}y';"
    git add -- $fixturePath
    git -c user.name=Test -c user.email=test@example.invalid commit --quiet -m Fixture
    gitleaks detect --redact --config $config "--log-opts=--diff-merges=first-parent $base..HEAD"

    Copy-Item $fixturePath outside-fixture.js
    Set-Content $fixturePath "const fixture = '${prefix}z';"
    git add -- $fixturePath outside-fixture.js
    git -c user.name=Test -c user.email=test@example.invalid commit --quiet -m 'Synthetic leaks'
    $PSNativeCommandUseErrorActionPreference = $false
    foreach ($path in $fixturePath, 'outside-fixture.js') {
        gitleaks detect --redact --config $config "--log-opts=--diff-merges=first-parent HEAD^..HEAD -- $path"
        if ($LASTEXITCODE -ne 1) { throw "Expected a leak in $path, got exit code $LASTEXITCODE" }
    }
} finally {
    Pop-Location
    if ($sandbox.StartsWith([IO.Path]::GetTempPath(), [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}

exit 0
