export async function authorizeQuery(request) {
  const response=await fetch(process.env.COAL_AUTH_URL,{method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer '+process.env.COAL_AUTH_TOKEN},
    body:JSON.stringify({tool:request.tool}),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('当前会话未获准执行该查询，或权限已撤销');
}
