#requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('vulkan', 'cuda12')][string]$Backend = 'vulkan',
    [switch]$DownloadModels,
    [switch]$DownloadExtraModels,
    [switch]$DownloadAnalysisEngine
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$configPath = Join-Path $PSScriptRoot 'config.json'
$settings = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$runtimeDirectory = Join-Path $PSScriptRoot "runtime/$Backend"
$headers = @{ 'User-Agent' = 'Qwen-Image-Edit-Standalone'; Accept = 'application/vnd.github+json' }

function Save-Download([string]$Uri, [string]$Destination, [string]$Sha256 = '') {
    if (-not (Test-Path -LiteralPath $Destination -PathType Leaf)) {
        [IO.Directory]::CreateDirectory((Split-Path -Parent $Destination)) | Out-Null
        $partial = "$Destination.part"
        Write-Host "다운로드: $Uri"
        & curl.exe --location --fail --retry 3 --continue-at - --output $partial $Uri
        if ($LASTEXITCODE -ne 0) { throw "다운로드 실패. 다시 실행하면 이어받습니다: $partial" }
        Move-Item -LiteralPath $partial -Destination $Destination
    }
    if ($Sha256 -and (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -ine $Sha256) {
        throw "SHA256 불일치. 해당 파일을 확인 후 제거하고 다시 설치하세요: $Destination"
    }
}

if ($DownloadAnalysisEngine) {
    $archive = Join-Path $PSScriptRoot 'downloads/llama-b12110-bin-win-vulkan-x64.zip'
    Save-Download 'https://github.com/ggml-org/llama.cpp/releases/download/b12110/llama-b12110-bin-win-vulkan-x64.zip' $archive '9732a5e48887ca54d0bfe4af4324dc85fd56cd8cda19b52df3542fa6ebe6874f'
    Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $PSScriptRoot 'runtime/analysis') -Force
    Write-Host '이미지 분석 엔진 준비 완료. 비전 모델은 -DownloadExtraModels로 준비합니다.'
    if (-not $DownloadModels -and -not $DownloadExtraModels) { return }
}

$engine = @(Get-ChildItem -LiteralPath $runtimeDirectory -Filter 'sd-cli.exe' -Recurse -File -ErrorAction SilentlyContinue)
if ($engine.Count -eq 0) {
    $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest' -Headers $headers
    $assets = @($release.assets | Where-Object { $_.name -match "^sd-.+-bin-win-$Backend-x64\.zip$" })
    if ($assets.Count -ne 1) { throw '공식 릴리스에서 Windows 실행 파일을 찾지 못했습니다. README.md의 수동 설치 방법을 확인하세요.' }
    if ($Backend -eq 'cuda12') {
        $cudaRuntime = @($release.assets | Where-Object { $_.name -eq 'cudart-sd-bin-win-cu12-x64.zip' })
        if ($cudaRuntime.Count -ne 1) { throw 'CUDA 런타임 패키지를 찾지 못했습니다.' }
        $assets += $cudaRuntime
    }
    foreach ($asset in $assets) {
        $archive = Join-Path $PSScriptRoot "downloads/$($release.tag_name)/$($asset.name)"
        $digest = if ($asset.digest -like 'sha256:*') { $asset.digest.Substring(7) } else { '' }
        Save-Download $asset.browser_download_url $archive $digest
        Expand-Archive -LiteralPath $archive -DestinationPath $runtimeDirectory -Force
    }
    $engine = @(Get-ChildItem -LiteralPath $runtimeDirectory -Filter 'sd-cli.exe' -Recurse -File)
}
if ($engine.Count -ne 1) { throw "실행 엔진이 하나여야 합니다. 폴더를 확인하세요: $runtimeDirectory" }
$deviceOutput = & $engine[0].FullName --list-devices 2>&1
if ($LASTEXITCODE -ne 0) { throw '엔진 장치 조회 실패. 그래픽 드라이버와 런타임 DLL을 확인하세요.' }
$devices = @($deviceOutput | ForEach-Object { "$_" } | Where-Object { $_ -match '^(Vulkan\d+|CUDA\d+)\t' })
$preferred = @($devices | Where-Object { $_ -match 'NVIDIA' })
if ($preferred.Count -eq 0) { $preferred = $devices }
if ($preferred.Count -eq 0) { throw '사용 가능한 GPU를 찾지 못했습니다. 엔진의 --list-devices 출력을 확인하세요.' }
$settings.backend = ($preferred[0] -split "`t")[0]
$settings.engine = [IO.Path]::GetRelativePath($PSScriptRoot, $engine[0].FullName).Replace('\', '/')
$settings | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $configPath -Encoding utf8
Write-Host "실행 엔진 준비: $($engine[0].FullName)"
Write-Host "선택 GPU: $($preferred[0])"

if ($DownloadModels) {
    $downloads = @(
        @{ key = 'vae'; repo = 'Comfy-Org/Qwen-Image_ComfyUI'; file = 'split_files/vae/qwen_image_vae.safetensors' },
        @{ key = 'text_encoder'; repo = 'mradermacher/Qwen2.5-VL-7B-Instruct-GGUF'; file = 'Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf' },
        @{ key = 'vision_encoder'; repo = 'mradermacher/Qwen2.5-VL-7B-Instruct-GGUF'; file = 'Qwen2.5-VL-7B-Instruct.mmproj-Q8_0.gguf' }
    )
    foreach ($item in $downloads) {
        $destination = if ($settings.model -match 'qwen[_-]image[_-]edit[_-]2511') { [IO.Path]::GetFullPath($settings.($item.key), $PSScriptRoot) } else { Join-Path $PSScriptRoot "models/$(Split-Path -Leaf $item.file)" }
        $metadata = Invoke-RestMethod -Uri "https://huggingface.co/api/models/$($item.repo)?blobs=true"
        $file = @($metadata.siblings | Where-Object { $_.rfilename -eq $item.file })
        if ($file.Count -ne 1 -or -not $file[0].lfs.sha256) { throw "모델 파일의 SHA256을 확인하지 못했습니다: $($item.file)" }
        Save-Download "https://huggingface.co/$($item.repo)/resolve/main/$($item.file)" $destination $file[0].lfs.sha256
    }
    Write-Host '보조 모델 준비 완료. 기존 이미지 편집 GGUF는 다시 다운로드하지 않습니다.'
}
else { Write-Host '보조 모델도 받으려면: .\setup.ps1 -DownloadModels' }

if ($DownloadExtraModels) {
    $extra = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'extra-models.json') -Raw | ConvertFrom-Json
    foreach ($item in $extra) {
        $destination = Join-Path $PSScriptRoot "models/$($item.name)"
        Save-Download "https://huggingface.co/$($item.repo)/resolve/main/$($item.file)" $destination $item.sha256
        if ((Get-Item -LiteralPath $destination).Length -ne $item.size) { throw "모델 크기가 일치하지 않습니다: $destination" }
    }
    Write-Host 'FLUX.2 Klein 9B / Qwen Image 2.1 Turbo 보조 모델 준비 완료.'
}
