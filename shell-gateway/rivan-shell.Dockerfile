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

RUN useradd --create-home --uid 1001 --shell /bin/bash rivan

COPY --chown=rivan:rivan motd.sh /home/rivan/.rivan-motd.sh
RUN echo '[ -f ~/.rivan-motd.sh ] && . ~/.rivan-motd.sh' >> /home/rivan/.bashrc \
 && echo 'export PS1="\[\e[32m\]rivan@\h\[\e[0m\]:\[\e[34m\]\w\[\e[0m\]\$ "' >> /home/rivan/.bashrc

USER rivan
WORKDIR /home/rivan
CMD ["sleep", "infinity"]
