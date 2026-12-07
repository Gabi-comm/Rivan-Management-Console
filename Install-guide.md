# 1. Install Docker Desktop (skips if already installed)
if (-not (Test-Path "C:\Program Files\Docker\Docker\Docker Desktop.exe")) { winget install -e --id Docker.DockerDesktop }

# 2. Reload PATH so this window can find docker
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')

# 3. Start Docker Desktop and wait until the engine is running
Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"
Write-Host "Waiting for the Docker engine..."
do { Start-Sleep 3; docker info *> $null } until ($LASTEXITCODE -eq 0)
Write-Host "Docker engine running."

# 4. Test Docker
docker run --rm hello-world

# 5. Create .env with a random session secret (skips if it already exists)
cd C:\Users\Gab\Documents\GitHub\Rivan-Management-Console
if (-not (Test-Path .env)) {
  Copy-Item .env.example .env
  $s = -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Max 256) })
  (Get-Content .env) -replace '^SESSION_SECRET=.*', "SESSION_SECRET=$s" | Set-Content .env
}

# 6. Build and start the console (first time: 20-40 minutes)
docker compose up -d --build
docker compose ps


# when running
cd Rivan-Management-Console
docker compose up -d
