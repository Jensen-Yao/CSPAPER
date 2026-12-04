export function zoteroSelection(fields:Record<string,unknown>,slug:string):{uri:string;personal:boolean}|null {
  const legacy=fields['zotero-version']!==undefined?slug.match(/-([a-z0-9]{8})$/i)?.[1]:''
  const key=String(fields.zotero??legacy??'').trim().toUpperCase()
  if(!/^[A-Z0-9]{8}$/.test(key))return null
  const scope=String(fields['zotero-scope']??'')
  const group=/^group:([1-9]\d*)$/.exec(scope)
  if(group)return {uri:'zotero://select/groups/'+group[1]+'/items/'+key,personal:false}
  if(scope&&!/^(user:\d+|local:[a-f0-9]+)$/.test(scope))return null
  return {uri:'zotero://select/library/items/'+key,personal:true}
}
