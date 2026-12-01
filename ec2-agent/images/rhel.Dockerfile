# Rivan EC2 image for the "Red Hat Enterprise Linux 9" AMI (Rocky Linux 9, binary compatible).
#   docker build -f images/rhel.Dockerfile -t rivan/ec2:rhel-9 images
FROM rockylinux:9
RUN dnf -y install openssh-server sudo ca-certificates curl-minimal wget unzip less nano vim-minimal \
      iproute iputils bind-utils net-tools iptables-nft libcap procps-ng python3 git passwd \
 && dnf clean all
RUN curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscli.zip \
 && unzip -q /tmp/awscli.zip -d /tmp && /tmp/aws/install && rm -rf /tmp/aws /tmp/awscli.zip
RUN sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config \
 && rm -f /etc/ssh/ssh_host_* \
 && mkdir -p /etc/rivan && printf 'Red Hat Enterprise Linux 9 (Rivan lab image, Rocky Linux userland)\n' > /etc/motd
COPY entrypoint.sh /usr/local/sbin/rivan-entrypoint
COPY rivan-init.sh /usr/local/sbin/rivan-init
COPY ec2-metadata /usr/local/bin/ec2-metadata
RUN chmod 755 /usr/local/sbin/rivan-entrypoint /usr/local/sbin/rivan-init /usr/local/bin/ec2-metadata
EXPOSE 22
ENTRYPOINT ["/usr/local/sbin/rivan-entrypoint"]
