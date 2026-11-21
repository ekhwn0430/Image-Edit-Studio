#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Image,
    [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Prompt,
    [string]$Output,
    [string]$Config = (Join-Path $PSScriptRoot 'config.json'),
    [ValidateRange(1, 1000)][int]$Steps = 20,
    [ValidateRange(64, 4096)][int]$Width = 512,
    [ValidateRange(64, 4096)][int]$Height = 512,
    [long]$Seed = 42,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Prompt)) { throw '편집 지시문이 비어 있습니다.' }
if ($Width % 16 -ne 0 -or $Height % 16 -ne 0) {
    throw 'Width와 Height는 16의 배수로 지정하세요.'
}
$configPath = (Resolve-Path -LiteralPath $Config).Path
$settings = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($settings.backend)) { throw '설정에 backend 장치 이름이 필요합니다. setup.ps1을 실행하세요.' }
$configDirectory = Split-Path -Parent $configPath
$paths = @{}
foreach ($key in @('engine', 'model', 'vae', 'text_encoder', 'vision_encoder')) {
    if ([string]::IsNullOrWhiteSpace($settings.$key)) { throw "설정에 '$key' 경로가 필요합니다." }
    $paths[$key] = [IO.Path]::GetFullPath($settings.$key, $configDirectory)
}
$workingDirectory = (Get-Location).ProviderPath
$imagePath = [IO.Path]::GetFullPath($Image, $workingDirectory)
if (-not $Output) {
    $Output = Join-Path $PSScriptRoot ('outputs/edit-{0}.png' -f (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
}
$outputPath = [IO.Path]::GetFullPath($Output, $workingDirectory)
if ([IO.Path]::GetExtension($outputPath) -ine '.png' -or $outputPath.Contains('%')) {
    throw '출력은 % 문자가 없는 .png 경로로 지정하세요.'
}
if (Test-Path -LiteralPath $outputPath) { throw "출력 경로가 이미 존재합니다: $outputPath" }

# ArgumentList를 사용해 한글, 공백, 따옴표를 셸 재해석 없이 전달한다.
$nativeArguments = @(
    '--backend', $settings.backend,
    '--diffusion-model', $paths.model,
    '--vae', $paths.vae,
    '--llm', $paths.text_encoder,
    '--llm_vision', $paths.vision_encoder,
    '--model-args', 'qwen_image_zero_cond_t=true',
    '--cfg-scale', '2.5',
    '--sampling-method', 'euler',
    '--flow-shift', '3',
    '--offload-to-cpu',
    '--vae-tiling',
    '--steps', "$Steps", '--width', "$Width", '--height', "$Height",
    '--seed', "$Seed", '-r', $imagePath, '-p', $Prompt, '-o', $outputPath
)
$requiredFiles = @($paths.engine, $paths.model, $paths.vae, $paths.text_encoder, $paths.vision_encoder, $imagePath)
$missing = @($requiredFiles | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) })
if ($DryRun) {
    [ordered]@{ executable = $paths.engine; arguments = $nativeArguments; missing_files = $missing } |
        ConvertTo-Json -Depth 4
    return
}
if ($missing.Count -gt 0) {
    throw ("필요한 파일이 없습니다. setup.ps1과 README.md를 확인하세요:`n" + ($missing -join "`n"))
}

[IO.Directory]::CreateDirectory((Split-Path -Parent $outputPath)) | Out-Null
$startInfo = [Diagnostics.ProcessStartInfo]::new()
$startInfo.FileName = $paths.engine
$startInfo.WorkingDirectory = Split-Path -Parent $paths.engine
$startInfo.UseShellExecute = $false
foreach ($argument in $nativeArguments) { $startInfo.ArgumentList.Add($argument) }
$process = [Diagnostics.Process]::Start($startInfo)
try {
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "이미지 편집 엔진 실행 실패 (종료 코드: $($process.ExitCode)). 위 엔진 로그를 확인하세요." }
    if (-not (Test-Path -LiteralPath $outputPath -PathType Leaf)) { throw "엔진이 결과 파일을 생성하지 않았습니다: $outputPath" }
    Write-Host "저장 완료: $outputPath"
}
finally {
    if (-not $process.HasExited) { $process.Kill($true); $process.WaitForExit() }
    $process.Dispose()
}
