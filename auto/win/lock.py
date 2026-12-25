"""flock for Git Bash, which has none: lock.py FILE SECONDS

run.sh starts this as a coprocess. It prints "locked" once it holds FILE, or "busy" after
SECONDS, and keeps the lock until its stdin closes. That happens when run.sh ends, however it
ends, and Windows drops the lock with the process, so a power cut leaves nothing behind."""
import msvcrt, sys, time

deadline = time.monotonic() + float(sys.argv[2])
with open(sys.argv[1], "a+") as f:
    while True:
        try:
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            break
        except OSError:
            if time.monotonic() >= deadline:
                print("busy", flush=True)
                sys.exit(1)
            time.sleep(2)
    print("locked", flush=True)
    sys.stdin.read()
