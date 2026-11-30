# Shown when a RivanShell session starts.
printf '\e[36m'
cat <<'BANNER'
  ____  _                    ____  _          _ _
 |  _ \(_)_   ____ _ _ __   / ___|| |__   ___| | |
 | |_) | \ \ / / _` | '_ \  \___ \| '_ \ / _ \ | |
 |  _ <| |\ V / (_| | | | |  ___) | | | |  __/ | |
 |_| \_\_| \_/ \__,_|_| |_| |____/|_| |_|\___|_|_|
BANNER
printf '\e[0m'
echo "  Account: ${RIVAN_ACCOUNT_NAME} (${RIVAN_ACCOUNT_ID})"
echo "  Ubuntu 24.04 · your files in ~ are kept between sessions"
echo "  Tools: ip, ping, traceroute, dig, curl, nc, git, vim, nano, jq, aws"
echo "  S3:    aws configure (key from Security credentials), then aws s3 ls"
echo
