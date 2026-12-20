# Containerized installation

Here we provide a convenient way to install [OpenACS](https://openacs.org/) togehter with the
Aframe-VR package and a [Janus WebRTC Gateway](https://janus.conf.meetecho.com/).

The aframe-vr image we build here is based on the [OpenACS Docker](https://github.com/gustafn/docker-ns/tree/main/openacs)
image, but with rootless execution, no SSL builtin and no strict
Docker dependency.

The idea is to make the setup both simpler for those testing the thing
out and better suited for Kubernetes execution, where typically SSL
comes at the very end, in form of an encrypted Ingress or similar.

## Quickstart

Both [Podman](https://podman.io/) and
[Docker](https://www.docker.com/) are supported. If you use Docker,
just replace `podman` with `docker` in the command lines.

```bash

cd containers
./create-secrets.sh
podman compose up --build

```

Creating the secrets is needed for them to be passed to both Postgres
and OpenACS for them to talk to each other. It is a one-time
operation.

The system will be accessible at <http://localhost:8000>.

After the first start, the system has to be provided with a couple of
information, such as the website and an administrator user. It will
then setup everything for you to step right into it.

If you messed around too much and want to start from scratch, just delete the volumes and start again:

```bash

cd containers
podman compose down -v && podman compose up --build

```

`--build` tells the system to rebuild the image if they changed or if
they are missing. It can be kept around safely, as the systems knows
what is already there.

Have fun in VR!
