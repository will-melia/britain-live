#!/usr/bin/env python3
# Joins Kenney Train Kit (CC0) carriages into whole four-car trains, and two cars into a tram.
# Usage: build-trains.py <folder with the kit GLBs and colormap.png> <output folder>
import struct,json,copy,sys,math
src,out=sys.argv[1],sys.argv[2]
def load(p):
    b=open(p,'rb').read(); n=struct.unpack('<I',b[12:16])[0]
    j=json.loads(b[20:20+n]); o=20+n; m=struct.unpack('<I',b[o:o+4])[0]
    return j,b[o+8:o+8+m]
def zrange(j):
    a=[j['accessors'][p['attributes']['POSITION']] for m in j['meshes'] for p in m['primitives']]
    # node translations are only used for wheels and the collector, which sit inside the body length
    body=j['accessors'][j['meshes'][j['nodes'][0]['mesh']]['primitives'][0]['attributes']['POSITION']]
    return body['min'][2],body['max'][2]
GAP=0.1
FOUR=[('a',False),('b',False),('c',False),('a',True)]  # front to back, nose towards +Z
KINDS={k:[(f'train-electric-{k}-{c}',flip) for c,flip in FOUR] for k in ['bullet','city','square']}
KINDS['tram']=[('train-tram-modern',False),('train-tram-modern',True)]
for kind,cars in KINDS.items():
    loaded=[load(f'{src}/{name}.glb') for name,_ in cars]
    lengths=[zrange(j)[1]-zrange(j)[0] for j,_ in loaded]
    total=sum(lengths)+GAP*(len(cars)-1)
    front=total/2
    g={'asset':{'version':'2.0','generator':'britain-live train joiner (Kenney Train Kit parts)'},'scene':0,'scenes':[{'nodes':[]}],
       'nodes':[],'meshes':[],'accessors':[],'bufferViews':[]}
    blob=bytearray()
    for (_,flip),(j,bin_),length in zip(cars,loaded,lengths):
        lo,hi=zrange(j); centre=(lo+hi)/2
        V,A,M,N=len(g['bufferViews']),len(g['accessors']),len(g['meshes']),len(g['nodes'])
        base=len(blob); blob+=bin_; blob+=b'\0'*(-len(blob)%4)
        for v in j['bufferViews']:
            v=dict(v); v['buffer']=0; v['byteOffset']=v.get('byteOffset',0)+base; g['bufferViews'].append(v)
        for a in j['accessors']:
            assert 'sparse' not in a
            a=dict(a); a['bufferView']+=V; g['accessors'].append(a)
        for m in j['meshes']:
            m=copy.deepcopy(m)
            for p in m['primitives']:
                p['attributes']={k:v+A for k,v in p['attributes'].items()}; p['indices']+=A
                assert p.get('material',0)==0
            g['meshes'].append(m)
        for nd in j['nodes']:
            nd=dict(nd); nd['mesh']+=M
            if 'children' in nd: nd['children']=[c+N for c in nd['children']]
            g['nodes'].append(nd)
        z=front-length/2
        wrap={'name':f'car-{len(g["scenes"][0]["nodes"])+1}','children':[N+r for r in j['scenes'][0]['nodes']],
              'translation':[0,0,z+(centre if flip else -centre)]}
        if flip: wrap['rotation']=[0,1,0,0]
        g['scenes'][0]['nodes'].append(len(g['nodes'])); g['nodes'].append(wrap)
        front-=length+GAP
    j0=loaded[0][0]
    png=open(f'{src}/colormap.png','rb').read()
    g['bufferViews'].append({'buffer':0,'byteOffset':len(blob),'byteLength':len(png)}); blob+=png; blob+=b'\0'*(-len(blob)%4)
    g['images']=[{'bufferView':len(g['bufferViews'])-1,'mimeType':'image/png','name':'colormap'}]
    for k in ('materials','textures','samplers','extensionsUsed'): g[k]=j0[k]
    g['buffers']=[{'byteLength':len(blob)}]
    js=json.dumps(g,separators=(',',':')).encode(); js+=b' '*(-len(js)%4)
    data=struct.pack('<III',0x46546C67,2,28+len(js)+len(blob))+struct.pack('<II',len(js),0x4E4F534A)+js+struct.pack('<II',len(blob),0x004E4942)+blob
    open(f'{out}/{kind}.glb','wb').write(data)
    print(kind,len(data),round(total,2))
