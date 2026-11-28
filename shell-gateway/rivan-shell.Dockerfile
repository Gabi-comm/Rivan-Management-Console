# The Ubuntu environment each Rivan account gets in RivanShell.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      bash-completion ca-certificates curl wget dnsutils iproute2 iputils-ping \
      traceroute net-tools netcat-openbsd nano vim less htop jq git unzip \
      mariadb-client postgresql-client \
    && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 1001 --shell /bin/bash rivan

COPY --chown=rivan:rivan motd.sh /home/rivan/.rivan-motd.sh
RUN echo '[ -f ~/.rivan-motd.sh ] && . ~/.rivan-motd.sh' >> /home/rivan/.bashrc \
 && echo 'export PS1="\[\e[32m\]rivan@\h\[\e[0m\]:\[\e[34m\]\w\[\e[0m\]\$ "' >> /home/rivan/.bashrc

USER rivan
WORKDIR /home/rivan
CMD ["sleep", "infinity"]
