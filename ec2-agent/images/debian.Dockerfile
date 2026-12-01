# Rivan EC2 image for Debian-family AMIs: Ubuntu 24.04 / 22.04, Debian 12 and Rivan Linux.
#   docker build -f images/debian.Dockerfile --build-arg BASE=ubuntu:24.04 -t rivan/ec2:ubuntu-24.04 images
ARG BASE=ubuntu:24.04
FROM ${BASE}
ARG MOTD="Welcome to your Rivan EC2 instance"
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server sudo ca-certificates curl wget unzip less nano vim-tiny \
      iproute2 iputils-ping dnsutils net-tools iptables libcap2-bin procps python3 git htop \
 && rm -rf /var/lib/apt/lists/*
# AWS CLI v2 (uses the instance role through the metadata service).
RUN curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscli.zip \
 && unzip -q /tmp/awscli.zip -d /tmp && /tmp/aws/install && rm -rf /tmp/aws /tmp/awscli.zip
RUN sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config \
 && rm -f /etc/ssh/ssh_host_* \
 && mkdir -p /etc/rivan && printf '%s\n' "$MOTD" > /etc/motd
COPY entrypoint.sh /usr/local/sbin/rivan-entrypoint
COPY rivan-init.sh /usr/local/sbin/rivan-init
COPY ec2-metadata /usr/local/bin/ec2-metadata
RUN chmod 755 /usr/local/sbin/rivan-entrypoint /usr/local/sbin/rivan-init /usr/local/bin/ec2-metadata
EXPOSE 22
ENTRYPOINT ["/usr/local/sbin/rivan-entrypoint"]
