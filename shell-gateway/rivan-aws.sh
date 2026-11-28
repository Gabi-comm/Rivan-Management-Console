# Default AWS CLI settings for Rivan S3, written once into the persistent home volume.
# Never contains credentials; `aws configure` adds those to ~/.aws/credentials.
if [ -n "$HOME" ] && [ ! -e "$HOME/.aws/config" ]; then
  mkdir -p "$HOME/.aws"
  cat > "$HOME/.aws/config" <<CONFIG
[default]
region = ${RIVAN_REGION:-ap-southeast-1}
s3 =
    addressing_style = path
    signature_version = s3v4
CONFIG
fi
