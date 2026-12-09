$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path $env:USERPROFILE 'MushroomQA'
$runtime = Join-Path $root 'runtime'
New-Item -ItemType Directory -Force $runtime | Out-Null

function Get-VerifiedZip($url, $name, $sha, $destination) {
    $archive = Join-Path $runtime $name
    if (!(Test-Path $archive) -or (Get-FileHash $archive).Hash -ine $sha) {
        Write-Host "Downloading $name"
        curl.exe -fLsS --retry 2 --max-time 240 $url -o "$archive.part"
        if ($LASTEXITCODE -ne 0) { throw "Download failed for $name" }
        if ((Get-FileHash "$archive.part").Hash -ine $sha) { throw "Checksum mismatch for $name" }
        Move-Item -Force "$archive.part" $archive
    }
    if (!(Test-Path $destination)) {
        New-Item -ItemType Directory -Force "$destination.pending" | Out-Null
        tar.exe -xf $archive -C "$destination.pending"
        if ($LASTEXITCODE -ne 0) { throw "Extraction failed for $name" }
        Move-Item "$destination.pending" $destination
    }
    return Get-ChildItem -Directory $destination | Select-Object -First 1 -ExpandProperty FullName
}

$nodeVersion = (Invoke-RestMethod 'https://nodejs.org/dist/index.json') |
    Where-Object { $_.version -like 'v22.*' -and $_.lts } | Select-Object -First 1 -ExpandProperty version
$nodeDir = "https://nodejs.org/dist/$nodeVersion"
$nodeZip = "node-$nodeVersion-win-x64.zip"
$nodeSha = (((Invoke-WebRequest -UseBasicParsing "$nodeDir/SHASUMS256.txt").Content -split "`n") |
    Where-Object { $_ -match ('\s' + [regex]::Escape($nodeZip) + '\s*$') }) -split '\s+'
if (!($nodeSha[0] -match '^[a-f0-9]{64}$')) { throw 'Node package checksum unavailable' }
$node = @(Get-VerifiedZip "$nodeDir/$nodeZip" $nodeZip $nodeSha[0] (Join-Path $runtime $nodeVersion)) | Select-Object -Last 1
$api = 'https://api.adoptium.net/v3/assets/feature_releases/21/ga?architecture=x64&heap_size=normal&image_type=jdk&jvm_impl=hotspot&os=windows&page_size=1&vendor=eclipse'
$jdkRelease = (Invoke-RestMethod $api)[0]
$jdk = $jdkRelease.binaries[0].package
if (!($jdk.checksum -match '^[a-f0-9]{64}$') -or $jdk.link -notlike 'https://github.com/adoptium/*') {
    throw 'Temurin package metadata invalid'
}
$java = @(Get-VerifiedZip $jdk.link $jdk.name $jdk.checksum (Join-Path $runtime $jdkRelease.release_name)) | Select-Object -Last 1
@{javaHome=$java; nodeExe=(Join-Path $node 'node.exe')} | ConvertTo-Json -Compress |
    Set-Content -Encoding ascii (Join-Path $root 'runtime.json')
& (Join-Path $node 'node.exe') --version
& (Join-Path $java 'bin\java.exe') -version
if ($LASTEXITCODE -ne 0) { throw 'Java version check failed' }
