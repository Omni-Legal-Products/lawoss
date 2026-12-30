#!/bin/sh
set -eu

# Preserve the complete userspace and module tree on the immutable disk.
# Reuse the exact ELF verified in the guest build. Never place mutable
# configuration, workspace files or checkpoints on the shared image.
test ! -e /rootfs/opt/protected-engine-check/protected-opencode
install -m 0555 /measured/protected-opencode /rootfs/opt/legalwork/opencode
digest=$(sha256sum /rootfs/opt/legalwork/opencode)
grep -Fq "\"binarySha256\":\"${digest%% *}\"" /rootfs/opt/protected-opencode-guest-proof.json
mksquashfs /rootfs /out/rootfs.squashfs -noappend -comp lz4 -processors 2 -no-progress

# Use the static BusyBox and modules from the same Debian guest as /out/kernel.
set -- /rootfs/usr/lib/modules/*/kernel
test "$#" -eq 1
modules=$1
mkdir -p /bootstrap/bin /bootstrap/dev /bootstrap/sys /bootstrap/newroot
install -m 0755 /rootfs/usr/bin/busybox /bootstrap/bin/busybox
install -m 0755 /init-virtio-root /bootstrap/init
cp "$modules"/drivers/virtio/virtio_ring.ko "$modules"/drivers/virtio/virtio.ko \
   "$modules"/drivers/virtio/virtio_mmio.ko "$modules"/drivers/block/virtio_blk.ko \
   "$modules"/fs/squashfs/squashfs.ko /bootstrap/

cd /bootstrap
find . -print0 > /tmp/boot-files
cpio --null -o -H newc < /tmp/boot-files > /tmp/boot.cpio
gzip -n -1 -c /tmp/boot.cpio > /out/initrd.gz
