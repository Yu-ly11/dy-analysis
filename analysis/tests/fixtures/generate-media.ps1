# Generates synthetic speech and geometric test video; never reads collected media.
$ErrorActionPreference = 'Stop'
$fixtureDirectory = Join-Path $PSScriptRoot 'media'
New-Item -ItemType Directory -Path $fixtureDirectory -Force | Out-Null
$ffmpegCommand = if ($env:FFMPEG_PATH) { $env:FFMPEG_PATH } else { 'ffmpeg' }
$temporaryAudio = Join-Path ([System.IO.Path]::GetTempPath()) ('dy-fixture-' + [guid]::NewGuid() + '.wav')
$speaker = New-Object -ComObject SAPI.SpVoice
$voices = $speaker.GetVoices()
foreach ($voice in $voices) { if ($voice.GetDescription() -match 'Chinese') { $speaker.Voice = $voice; break } }
$stream = New-Object -ComObject SAPI.SpFileStream
try {
    $stream.Open($temporaryAudio, 3, $false)
    $speaker.AudioOutputStream = $stream
    $speaker.Rate = 0
    $speaker.Speak('这是一个用于软件测试的合成视频。蓝色圆形代表开头，黄色方形代表内容。请检查视频声音和文字是否能够正常处理。') | Out-Null
    $stream.Close()
    & $ffmpegCommand -hide_banner -loglevel error -y -f lavfi -i 'color=c=0x3157d5:s=480x640:r=25' -i $temporaryAudio -vf 'drawbox=x=60:y=100:w=150:h=150:color=yellow:t=fill,drawbox=x=230:y=300:w=180:h=180:color=white:t=fill' -t 9 -c:v libx264 -pix_fmt yuv420p -c:a aac -map_metadata -1 -movflags +faststart (Join-Path $fixtureDirectory 'sample.mp4')
    if ($LASTEXITCODE -ne 0) { throw 'Fixture video generation failed' }
    & $ffmpegCommand -hide_banner -loglevel error -y -i (Join-Path $fixtureDirectory 'sample.mp4') -frames:v 1 -map_metadata -1 (Join-Path $fixtureDirectory 'frame.jpg')
    if ($LASTEXITCODE -ne 0) { throw 'Fixture frame generation failed' }
} finally {
    if (Test-Path -LiteralPath $temporaryAudio) { Remove-Item -LiteralPath $temporaryAudio }
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($speaker) | Out-Null
    [System.Runtime.InteropServices.Marshal]::ReleaseComObject($stream) | Out-Null
}
