# Kaggle

Two files, nothing more: `kernel-metadata.json` and `aurotrone-gpu-probe.ipynb`.

The account is Arow's own (`arow@example.com@gmail.com`), never Aarav's personal one. The flow is the Kaggle
API (`kaggle kernels push`, `kaggle kernels status`, `kaggle kernels output`) with the token at
`/home/container/keys/kaggle` (mode 600) - Kaggle issues it from the account's settings page.

Quota, as Kaggle states it: a TPU session is 9 hours and TPU time is 20 hours per week; GPU sessions run
on the free T4 x2 pool with a weekly cap shown in the account. The kernel is marked private and has no
dataset or competition attached, so a push cannot read anything of his.

`aurotrone-gpu-probe.ipynb` only reports what the session has: GPU name and memory, TPU env, torch
version, and a small matmul timing, written to `/kaggle/working/aurotrone-probe.json`.

## The steps, in order (so nothing is improvised later)

1. Signup at `https://www.kaggle.com/account/login?phase=startRegisterTab&returnUrl=%2Fsignup` ->
   "Register with Email". Fields: email, password, full name/username (Kaggle wants 6+ characters, so
   `aurotrone`), then a reCAPTCHA that a human has to tap through the hub's live view.
2. The verification mail arrives in Arow's own mailbox; read it over the Google API (never from a
   screenshot) and open the link.
3. Settings -> API -> "Create New Token": that downloads `kaggle.json` with a username and key. Keep the
   key at `/home/container/keys/kaggle` (mode 600) as `KAGGLE_USERNAME`/`KAGGLE_KEY` lines or the json
   itself; never print it.
4. `kaggle kernels push -p kaggle/`, `kaggle kernels status arowai/aurotrone-gpu-probe`,
   `kaggle kernels output arowai/aurotrone-gpu-probe -p /tmp/kout`, then read `aurotrone-probe.json`.
5. TPU: needs Kaggle's identity verification on the account. That step stops and goes to the owner -
   never work around it.
