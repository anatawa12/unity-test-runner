# anatawa12's Unity Test Runner

A GitHub Actions Workflow that is for running unity tests.

> [!NOTE]
> v0.2 is under development and not released yet. This README is for v0.2.
> For the current version, see [the README of v0.1](https://github.com/anatawa12/unity-test-runner/blob/v0.1/README.md).

## Differences from GameCI

- No need to store password to secrets!
  - GameCI recently requires storing passwords.
  - This workflow only needs `UnityEntitlementLicense.xml` which is what similar to `ulf` files, which does not contain such credentials
  - However, it expires in 1 month so we need to recreate it periodically, about once a month.
    - There is action to do this, but requires unity email / password.
- Unity log are output to GitHub Actions in real-time
  - You can investigate workflow freeze without needing cancelling workflow and downloading artifacts
- Works with alpha and beta versions of Unity
  - Unity is downloaded directly from Unity's server, so you can use new versions as soon as they are released, without waiting for docker images.
- No additional credentials exposed to Unity
  - Except for several specified directories like project and artifacts, no credentials are exposed to Unity engine.
  - `UnityEntitlementLicense.xml` is visible only to Unity Licencing Client, not to Unity itself so your C# code cannot (hard to) take your license away.

## Setup

For list of options, please refer [action.yaml](./action.yml).

```yaml
name: 'build-test'

jobs:
  test: # make sure the action works on a clean machine without building
    runs-on: ${{ matrix.on }}
    steps:
      # checkout your repository
      - uses: actions/checkout@v7

      - uses: anatawa12/unity-test-runner@v0.2
        with:
          licenseXml: ${{ secrets.UNITY_LICENSE_XML }}

      - uses: actions/upload-artifact@v7
        with:
          name: Unity Test Results
          path: artifacts
```

### Supported Unity versions

Unity 2022.2 or later is supported on the default image.
Older versions do not work on it because of incompatibilities with newer Linux distributions, so they need a [`baseImage`](#base-image) which supports them, like images from GameCI with `install: none`.

### Modules

No modules are installed by default. Use `modules` to install them, for example to run tests with `-buildTarget Win64`.

```yaml
      - uses: anatawa12/unity-test-runner@v0.2
        with:
          licenseXml: ${{ secrets.UNITY_LICENSE_XML }}
          modules: windows-mono
          customParameters: -buildTarget Win64
```

Submodules, like Android SDK, NDK and OpenJDK of `android`, are not supported yet. You can still build asset bundles without them, but might not be able to build players.

### Base image

By default, Unity is installed into `baseImage` on every run. To add packages, extend the default image:

```dockerfile
FROM ghcr.io/anatawa12/unity-test-runner/editor-base:1-ubuntu24.04
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg
```

For other images, see [editor-base.Dockerfile](./containers/editor-base.Dockerfile) for the required packages.

You can also use Unity already installed in `baseImage` by excluding it from installation with `install`. This allows you to keep using images from GameCI, and to run experimental or enterprise releases which this action cannot install.

- `full` (default): Installs Unity and `modules`. The image should not contain Unity.
- `modules`: Installs only `modules` into Unity in the image. `unityVersion` has to match the version of Unity in the image. Modules for Windows, macOS and Android need `bsdtar` in the image, which is in `libarchive-tools` on Ubuntu and is not in images from GameCI.
- `none`: Installs nothing.

For `modules` and `none`, the image has to set the following environment variables with `ENV`:

- `UNITY_PATH`: The directory Unity is installed in. Modules are installed into it, and `$UNITY_PATH/Editor/Unity` is executed. Images from GameCI set this.
- `UNITY_EDITOR_PATH` (optional): The path to the executable to run instead of `$UNITY_PATH/Editor/Unity`.

```yaml
      - uses: anatawa12/unity-test-runner@v0.2
        with:
          licenseXml: ${{ secrets.UNITY_LICENSE_XML }}
          baseImage: your-registry/your-unity-image
          install: none
```

#### Hooks

Shell scripts at `/etc/unity-test-runner/before-unity.d/*.sh` in the image are sourced by `bash` in order of their names, after installing Unity and before running it.
In them, you can modify the environment variables for Unity, and Unity itself. The action fails if a command in them fails like with `set -e`, or if they call `exit`.
`UNITY_PATH` and `UNITY_VERSION` are available in them, but with `install: none`, `UNITY_VERSION` is not set and `UNITY_PATH` is what the image sets.

```dockerfile
FROM ghcr.io/anatawa12/unity-test-runner/editor-base:1-ubuntu24.04
COPY <<'EOS' /etc/unity-test-runner/before-unity.d/50-example.sh
case "$UNITY_VERSION" in
  2022.3.*) export EXAMPLE=1 ;;
esac
EOS
```

### Preparing license XML

To run unity with your credentials, you need to set contents of `UnityEntitlementLicense.xml` for Linux to UNITY_LICENSE_XML.

To make it easy to preparing unity license, we have `ghcr.io/anatawa12/unity-test-runner/activator` image.
Use following command to initiate activation process, and 

```bash
# --security-opt=seccomp=unconfined is necessary for keyring access
docker run --rm -it --pull=always --security-opt=seccomp=unconfined ghcr.io/anatawa12/unity-test-runner/activator:1
# Or with apple container
# container run --rm -it --arch=amd64 ghcr.io/anatawa12/unity-test-runner/activator:1
```

<!--
# --pull is not implemented
# container run --rm -it --pull=always --arch=amd64 ghcr.io/anatawa12/unity-test-runner/activator:1
-->

### Prepare Automatic Licensee renewing

When you want, you can set up [license-updater](./license-updater) somewhere, not necessarily be in same repository.
This requires email and password to be stored in GitHub Actions secrets, but allows you to run tests without periodic manual updates.

See its README for detailed information on setup

## Migrating from v0.1

- If you use `customImage` for a Unity version which the default image of v0.1 does not support, just remove it.
- If you use `customImage` to add packages, use [`baseImage`](#base-image) without Unity instead.
- If you want to keep using Unity in your `customImage`, specify it as `baseImage` with `install: none`.
- If your tests build IL2CPP players for Linux, add `modules: linux-il2cpp`.
- If you use Unity 2022.1 or older, keep using v0.1, or see [Supported Unity versions](#supported-unity-versions).

## Extra note on semantic versioning

This action is generally intended to use on GitHub-hosted Runner and with default image.
Therefore, environment requirements changes and `baseImage` requirement changes might be done in patch versions.
When you use `baseImage` or this on self-hosted runner, please pin patch version, or keep your runner updated to
reasonably newer version of runner and provide reasonably popular tools on environnt.

The OS of the default image might also be updated in patch versions.
The tags of `editor-base` include the OS, like `1-ubuntu24.04`, so `baseImage` based on it keeps the OS until you change the tag.
