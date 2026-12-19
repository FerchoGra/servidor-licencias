<#
  zip_limpio.ps1 - Crea un .zip del proyecto SIN claves ni secretos.

  Uso (en la carpeta que quieres comprimir, por ejemplo servidor-almacen
  o la carpeta que contiene servidor-almacen y servidor-licencias):
    .\zip_limpio.ps1
    .\zip_limpio.ps1 -Origen "C:\ruta\ProgramaInventario" -Salida "C:\Users\TU\Desktop\codigo.zip"

  Excluye: .env y .env.* (deja .env.example/.ejemplo), .git, node_modules, postgres,
  instalador, copias, *.dump, *.zip, factus.key, resultado_factus_*.json, *.antes_rescate, _respaldo*.
  Antes de comprimir busca secretos dentro de lo que SI se incluiria; si encuentra
  alguno, no crea el zip y dice en que archivo (nunca imprime el secreto).
  Si PowerShell bloquea scripts:  Set-ExecutionPolicy -Scope Process Bypass
#>
param(
    [string]$Origen = (Get-Location).Path,
    [string]$Salida = ""
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Origen = (Resolve-Path $Origen).Path.TrimEnd('\')
if (-not $Salida) {
    $nombre = Split-Path $Origen -Leaf
    $Salida = Join-Path ([Environment]::GetFolderPath("Desktop")) ("{0}_limpio_{1}.zip" -f $nombre, (Get-Date -Format "yyyyMMdd_HHmm"))
}
if ($Salida.StartsWith($Origen, [StringComparison]::OrdinalIgnoreCase)) { throw "La salida no puede estar dentro de la carpeta de origen." }

$carpetasFuera = @(".git","node_modules","postgres","instalador","copias","copias_antes_de_reiniciar","pruebas_factus_salida")
function Excluido($rel, $nombre, $esCarpeta) {
    if ($esCarpeta) { return ($carpetasFuera -contains $nombre) -or $nombre -like "_respaldo*" }
    if ($nombre -eq ".env" -or ($nombre -like ".env.*" -and $nombre -notmatch "\.(example|ejemplo)$")) { return $true }
    if ($nombre -like "*.env" -and $nombre -notmatch "\.(example|ejemplo)$" -and $nombre -ne "factus_sandbox.env.ejemplo") { return $true }
    if ($nombre -eq "factus.key" -or $nombre -like "*.dump" -or $nombre -like "*.zip" -or $nombre -like "*.antes_rescate") { return $true }
    if ($nombre -like "resultado_factus_*.json") { return $true }
    return $false
}

# Recorrido manual para poder saltar carpetas enteras
$incluir = New-Object System.Collections.ArrayList
function Recorrer($dir) {
    foreach ($e in Get-ChildItem -LiteralPath $dir -Force) {
        $rel = $e.FullName.Substring($Origen.Length + 1)
        if ($e.PSIsContainer) { if (-not (Excluido $rel $e.Name $true)) { Recorrer $e.FullName } }
        else { if (-not (Excluido $rel $e.Name $false)) { [void]$incluir.Add($e) } }
    }
}
Recorrer $Origen

# Busqueda de secretos en lo que se va a incluir
$patrones = @(
    @("llave PEM", "-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    @("llave privada Ed25519", "MC4CAQAwBQYDK2VwBCIE"),
    @("LICENSE_PRIVATE_KEY con valor", "LICENSE_PRIVATE_KEY\s*[=:]\s*['""]?[A-Za-z0-9+/=_-]{20,}"),
    @("DATABASE_URL con clave", "postgres(ql)?://[^:\s/]+:(?![\$\{<\*]|CLAVE|clave|password|PASSWORD|contrasena|TU_|xxx)[^@\s]{3,}@"),
    @("ADMIN_PASSWORD con valor", "ADMIN_PASSWORD\s*[=:]\s*['""]?[^\s'""]{4,}"),
    @("SESSION_SECRET con valor", "SESSION_SECRET\s*[=:]\s*['""]?[A-Za-z0-9+/=_-]{12,}"),
    @("client_secret con valor", "client_secret['""]?\s*[=:]\s*['""][A-Za-z0-9]{20,}['""]")
)
$textoExt = @(".js",".cjs",".mjs",".json",".html",".css",".sql",".md",".txt",".ps1",".nsh",".yml",".yaml",".cfg",".ini",".ejemplo",".example")
$hallazgos = @()
foreach ($f in $incluir) {
    if ($textoExt -notcontains $f.Extension.ToLower() -or $f.Length -gt 2MB) { continue }
    if ($f.Name -like "zip_limpio*" -or $f.Name -like "empaquetar_seguro*") { continue }  # no se auto-detecta
    foreach ($p in $patrones) {
        $r = Select-String -LiteralPath $f.FullName -Pattern $p[1] -List -ErrorAction SilentlyContinue
        if ($r) {
            $hallazgos += "$($f.FullName.Substring($Origen.Length + 1)) (linea $($r.LineNumber))  <- $($p[0])"
        }
    }
}
if ($hallazgos.Count -gt 0) {
    Write-Host "NO SE CREO EL ZIP. Posibles secretos en archivos que se incluirian:" -ForegroundColor Red
    $hallazgos | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
    Write-Host "Quita el secreto de ese archivo (o confirma que es un falso positivo) y vuelve a correr." -ForegroundColor Yellow
    exit 1
}

# Crear el zip (nombres con '/', compatibles en cualquier sistema)
if (Test-Path $Salida) { Remove-Item $Salida -Force }
$zip = [System.IO.Compression.ZipFile]::Open($Salida, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($f in $incluir) {
        $entrada = $f.FullName.Substring($Origen.Length + 1).Replace('\', '/')
        [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $entrada, [System.IO.Compression.CompressionLevel]::Optimal)
    }
} finally { $zip.Dispose() }

# Verificacion final sobre el zip ya creado
$zr = [System.IO.Compression.ZipFile]::OpenRead($Salida)
try {
    $malos = $zr.Entries | Where-Object { $_.Name -eq ".env" -or ($_.Name -like ".env.*" -and $_.Name -notmatch "\.(example|ejemplo)$") -or $_.FullName -match "(^|/)\.git/" -or $_.Name -eq "factus.key" }
    $total = $zr.Entries.Count
} finally { $zr.Dispose() }
if ($malos) { Remove-Item $Salida -Force; Write-Host "Se colo algo prohibido en el zip; se borro. Avisame." -ForegroundColor Red; exit 1 }

Write-Host ""
Write-Host "Zip limpio creado: $Salida" -ForegroundColor Green
Write-Host ("Archivos: {0}   Tamano: {1:N1} MB" -f $total, ((Get-Item $Salida).Length / 1MB))
Write-Host "Sin .env, .git, node_modules, postgres, copias ni llaves."
