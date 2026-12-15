const webVersion = '0.2.0-rc.2';
const desktopVersions = ['0.2.2-rc.3', '0.2.2-rc.5', '0.3.0-rc.2'];

// Desktop 0.3 delegates route admission to WebServer. Its private Web
// worker obtains an entry from the host's authentication provider.
export function serverAuthenticatesRoutes(version) {
  return version === '0.3.0-rc.2';
}

export async function authenticatedWorkerUrl(ctx,version) {
  const base=new URL('http://127.0.0.1:'+ctx.webServer.port+'/');
  if(!serverAuthenticatesRoutes(version))return ctx.connection.authenticatedUrl(base.href);

  // The authentication provider registers asynchronously. As in dsh-web-app,
  // request the entry once the loader has completed its startup handoff.
  await ctx.get('loader')?.await();
  ctx.fiber.assertActive();
  const entries=[];
  ctx.emit(ctx.webServer,'webserver/entry-url',base.href,entries);
  for(const entry of entries){
    if(!entry.open||typeof entry.url!=='string'||!URL.canParse(entry.url))continue;
    const url=new URL(entry.url);
    if(url.origin===base.origin&&url.pathname==='/'&&!url.username&&!url.password&&url.searchParams.get('token'))return url.href;
  }
  throw Error('WORKER_AUTHENTICATION_UNAVAILABLE');
}

export function supportedPlatform(platform) {
  return ['win32', 'linux', 'darwin'].includes(platform);
}

// The private worker has its own profile name, but uses the host's DSH ABI.
export function supportedRuntimeVersion(version) {
  return version === webVersion || desktopVersions.includes(version);
}

export function supportedHostVersion(profile, version) {
  return profile === 'desktop' ? desktopVersions.includes(version) : version === webVersion;
}

export function supportedHostDescription(profile) {
  return profile === 'desktop' ? 'DSH Desktop ' + desktopVersions.join(' 或 ') : 'DSH Web ' + webVersion;
}
