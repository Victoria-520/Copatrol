import zipfile,sys,os,stat
z=zipfile.ZipFile(sys.argv[1]); out=os.path.realpath(sys.argv[2])
for i in z.infolist():
    n=i.filename
    if n.startswith('/') or '..' in n.split('/') or any(p.lower()=='.git' for p in n.split('/')): print('skip',n); continue
    if stat.S_ISLNK(i.external_attr>>16): print('skiplink',n); continue
    d=os.path.realpath(os.path.join(out,n))
    if not d.startswith(out+os.sep): print('skip',n); continue
    if n.endswith('/'): os.makedirs(d,exist_ok=True); continue
    os.makedirs(os.path.dirname(d),exist_ok=True)
    with z.open(i) as s, open(d,'wb') as f: f.write(s.read())
print('ok')
