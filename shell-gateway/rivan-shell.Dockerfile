# The Ubuntu environment each Rivan account gets in RivanShell.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash-completion ca-certificates curl wget dnsutils iproute2 iputils-ping \
      traceroute net-tools netcat-openbsd nano vim less htop jq git unzip \
      mariadb-client postgresql-common gnupg \
    && rm -rf /var/lib/apt/lists/*

# psql from the PostgreSQL project (PGDG), so it matches the newest RDS engine (17).
# Ubuntu's own psql 16 breaks commands like \l against a 17 server; psql 17 also works with 15 and 16.
RUN /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
    && apt-get install -y --no-install-recommends postgresql-client-17 \
    && rm -rf /var/lib/apt/lists/*

# AWS CLI v2 (official bundle) for the Rivan S3 endpoint. No credentials are baked in:
# each user runs `aws configure` with an access key from Security credentials.
RUN arch="$(uname -m)" \
    && curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-${arch}.zip" -o /tmp/awscliv2.zip \
    && unzip -q /tmp/awscliv2.zip -d /tmp \
    && /tmp/aws/install --bin-dir /usr/local/bin --install-dir /usr/local/aws-cli \
    && rm -rf /tmp/aws /tmp/awscliv2.zip \
    && aws --version

# kubectl, pinned and checksum-verified, for Rivan EKS clusters. Download a cluster's kubeconfig
# from the console; rivan-kube.sh points KUBECONFIG at ~/.kube/config.
ARG KUBECTL_VERSION=v1.33.5
ARG KUBECTL_SHA256_AMD64=6a12d6c39e4a611a3687ee24d8c733961bb4bae1ae975f5204400c0a6930c6fc
ARG KUBECTL_SHA256_ARM64=6db7c5d846c3b3ddfd39f3137a93fe96af3938860eefdbf2429805ee1656e381
RUN arch="$(dpkg --print-architecture)" \
    && case "$arch" in amd64) sum="$KUBECTL_SHA256_AMD64";; arm64) sum="$KUBECTL_SHA256_ARM64";; *) echo "unsupported arch $arch" >&2; exit 1;; esac \
    && curl -fsSL "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${arch}/kubectl" -o /usr/local/bin/kubectl \
    && echo "${sum}  /usr/local/bin/kubectl" | sha256sum -c - \
    && chmod 0755 /usr/local/bin/kubectl \
    && kubectl version --client

# Path-style S3 through the VM's nginx :9000 listener (s3.rivan.internal maps to the
# Docker host via host-gateway; the shell gateway sets it). Overridable per container.
ENV AWS_ENDPOINT_URL_S3=http://s3.rivan.internal:9000
ENV AWS_ENDPOINT_URL_S3_CONTROL=http://s3.rivan.internal:9000
ENV AWS_ENDPOINT_URL_EKS=http://eks.rivan.internal:9000
COPY rivan-aws.sh /etc/profile.d/rivan-aws.sh
COPY rivan-kube.sh /etc/profile.d/rivan-kube.sh

RUN useradd --create-home --uid 1001 --shell /bin/bash rivan

COPY --chown=rivan:rivan motd.sh /home/rivan/.rivan-motd.sh
RUN echo '[ -f ~/.rivan-motd.sh ] && . ~/.rivan-motd.sh' >> /home/rivan/.bashrc \
 && echo 'export PS1="\[\e[32m\]rivan@\h\[\e[0m\]:\[\e[34m\]\w\[\e[0m\]\$ "' >> /home/rivan/.bashrc

USER rivan
WORKDIR /home/rivan
CMD ["sleep", "infinity"]
