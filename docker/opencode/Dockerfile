# opencode 2 with the Code Beaver plugin from this repository, isolated from any opencode
# installed on the host: its own config, agents, sessions and Code Beaver daemon.
# Build from the repository root:  docker build -f docker/opencode/Dockerfile -t code-beaver-opencode .
# Or use scripts/opencode-docker.sh, which builds it and mounts a project.

FROM rust:1-slim-bookworm AS daemon
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
RUN cargo build --release --locked

FROM debian:bookworm-slim
ARG OPENCODE_VERSION=2.4.3
ARG BUN_VERSION=1.4.2
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git unzip python3 ripgrep less \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --shell /bin/bash beaver
COPY --from=daemon /src/target/release/code-beaver /usr/local/bin/code-beaver
USER beaver
ENV HOME=/home/beaver
ENV PATH=/home/beaver/.opencode/bin:/home/beaver/.bun/bin:/usr/local/bin:/usr/bin:/bin
RUN curl -fsSL https://opencode.ai/v2/install | bash -s -- --version "${OPENCODE_VERSION}" --no-modify-path \
 && curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}" \
 && opencode --version
COPY --chown=beaver packages/opencode /opt/code-beaver/packages/opencode
RUN cd /opt/code-beaver/packages/opencode && bun install --frozen-lockfile \
 && cd plugins/code-beaver && bun install
COPY --chown=beaver docker/opencode/opencode.json /home/beaver/.config/opencode/opencode.json
RUN mkdir -p /home/beaver/.config/opencode/agents \
 && ln -s /opt/code-beaver/packages/opencode/agents/Sherlock.md /home/beaver/.config/opencode/agents/Sherlock.md \
 && git config --global user.name "Code Beaver sandbox" && git config --global user.email "sandbox@code-beaver.invalid" \
 && git config --global init.defaultBranch main && git config --global --add safe.directory '*'
COPY --chown=beaver docker/opencode/entrypoint.sh /usr/local/bin/code-beaver-entrypoint
COPY --chown=beaver docker/opencode/demo /opt/code-beaver-demo
COPY --chown=beaver docker/opencode/demo-review /opt/code-beaver-demo-review
COPY --chown=beaver docker/opencode/seed-review.sh /opt/code-beaver-demo-review/seed-review.sh
WORKDIR /work
ENTRYPOINT ["code-beaver-entrypoint"]
CMD ["opencode"]
