# GLB を、読み込みの軽い js（位置16ビット・向き8ビット・陰り8ビット）に直す。使い方: python glb2js.py 入力.glb 出力.js
import sys, json, struct, base64, numpy as np
b = open(sys.argv[1], 'rb').read(); n = struct.unpack('<I', b[12:16])[0]; J = json.loads(b[20:20+n]); B = b[28+n:]
T = {5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}; K = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}
def acc(i):
    a = J['accessors'][i]; v = J['bufferViews'][a['bufferView']]; k = K[a['type']]; o = v.get('byteOffset', 0)+a.get('byteOffset', 0); x = np.frombuffer(B, T[a['componentType']], a['count']*k, o).reshape(-1, k).astype('f8')
    return x/{5121: 255, 5123: 65535}.get(a['componentType'], 1) if a.get('normalized') else x
P = [p for m in J['meshes'] for p in m['primitives']]; pos = [acc(p['attributes']['POSITION']) for p in P]; lo = np.min([p.min(0) for p in pos], 0); hi = np.max([p.max(0) for p in pos], 0)
parts, buf = [], b''
def put(x):
    global buf; buf += x.tobytes(); buf += b'\0'*(-len(buf) % 4)
for p, q in zip(P, pos):
    m = J['materials'][p['material']]; r = m.get('pbrMetallicRoughness', {}); i = acc(p['indices']).ravel()
    assert len(q) < 65536; parts.append(dict(n=m['name'].split('.')[0], c=[round(x, 4) for x in r.get('baseColorFactor', [1, 1, 1])[:3]], r=round(r.get('roughnessFactor', 1), 3), m=round(r.get('metallicFactor', 1), 3), e=[round(x*m.get('extensions', {}).get('KHR_materials_emissive_strength', {}).get('emissiveStrength', 1), 3) for x in m.get('emissiveFactor', [0, 0, 0])], v=len(q), i=len(i)))
    put(np.round((q-lo)/(hi-lo)*65535).astype('<u2')); put(np.round(acc(p['attributes']['NORMAL'])*127).astype('i1')); put(np.round(acc(p['attributes']['COLOR_0'])[:, 0]*255).astype('u1')); put(i.astype('<u2'))
open(sys.argv[2], 'w').write('// tools/blender で作った車体の形（自動生成。手で直さない）\nexport default '+json.dumps(dict(lo=[round(float(x), 5) for x in lo], hi=[round(float(x), 5) for x in hi], parts=parts), separators=(',', ':'))[:-1]+',"d":"'+base64.b64encode(buf).decode()+'"};\n')
print(sys.argv[2].split('/')[-1], sum(p['i'] for p in parts)//3, [p['n'] for p in parts], len(buf))
