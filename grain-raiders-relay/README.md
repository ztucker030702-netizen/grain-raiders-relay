# Grain Raiders relay server

Lets friends play Grain Raiders over the internet with a 4-letter room code.
No port forwarding or VPN needed: every player connects out to this server.
One server works for both the web version and the Godot (.exe) version. It needs no packages:
just Node 18 or newer.

## Try it on your own PC first (optional)

With Node installed, run `node server.js` in this folder, then use `localhost:10000` as the
server address in two copies of the game on the same PC.

## Put it on Render (free, about 10 minutes, one time)

1. Make a free account at https://github.com. Click **New repository**, name it
   `grain-raiders-relay`, then choose **uploading an existing file** and drop in
   all the files from this folder (`server.js`, `package.json`, `render.yaml`, `README.md`).
   (Already uploaded an older copy? Upload the new `server.js` and `package.json` over it;
   Render redeploys by itself.)
2. Make a free account at https://render.com and sign in with GitHub.
3. Click **New > Web Service** and pick the `grain-raiders-relay` repository.
4. Settings: Runtime **Node**, Build command `npm install`, Start command `node server.js`,
   Instance type **Free**. Click **Deploy**.
5. When it says **Live**, Render shows an address like `grain-raiders-relay.onrender.com`.
   Opening it in a browser should say "Grain Raiders relay is running".

## Use it in the Godot version (Grain Raiders.exe)

- Host: on the title screen click **Host a game**, type your Render address in **Room-code server**
  (for example `grain-raiders-relay.onrender.com`), then click **Host with a room code**.
  The code shows on the farm-picking screen and in the pause menu.
- Friends: **Join a game**, type the same server address once (the game remembers it), type the
  code and click **Join with code**.

## Use it in the web version

On the start screen open **Server and LAN options** and type your Render address
(for example `grain-raiders-relay.onrender.com`). Every player types the same address once;
the game remembers it.

- The host clicks **Host online game** and gets a room code, shown at the top right.
- Friends type the code and click **Join with code**.

The free server goes to sleep after 15 minutes with nobody connected. The first player
to connect after that waits up to a minute while it wakes up. Once you're playing it stays awake.
