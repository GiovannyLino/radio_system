# Gera áudio SINTÉTICO (voz do Windows, pt-BR) a partir de um JSON de casos, para testes.
# Uso: powershell -File eval/gerar-audio.ps1 -Casos eval/casos-fase0.json -Saida <pasta>
param(
  [Parameter(Mandatory = $true)][string]$Casos,
  [Parameter(Mandatory = $true)][string]$Saida
)
Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $Saida | Out-Null
$lista = Get-Content -Raw -Encoding UTF8 $Casos | ConvertFrom-Json
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($c in $lista) {
  $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $s.SelectVoice('Microsoft Maria Desktop')
  $s.Rate = 1
  $arq = Join-Path $Saida ($c.id + '.wav')
  $s.SetOutputToWaveFile($arq, $fmt)
  $pb = New-Object System.Speech.Synthesis.PromptBuilder
  foreach ($f in $c.falas) {
    $pb.AppendText($f)
    $pb.AppendBreak([TimeSpan]::FromSeconds(2))
  }
  $s.Speak($pb)
  $s.Dispose()
  Write-Output $arq
}
