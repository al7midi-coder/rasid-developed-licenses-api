import {mkdir,copyFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const target=join(root,'dist-madar-fixture');
await mkdir(join(target,'src','routes'),{recursive:true});
for(const file of ['src/madar-staging-server.ts','src/routes/madar-gateway.ts','src/routes/madar-gateway.test.ts']){
  await copyFile(join(root,file),join(target,file));
}
const pkg={name:'madar-fixture-isolated',private:true,type:'module',
 scripts:{build:'tsc -p tsconfig.json',test:'vitest run src/routes/madar-gateway.test.ts',start:'node dist/madar-staging-server.js'},
 dependencies:{fastify:'5.11.2'},
 devDependencies:{typescript:'5.9.3',vitest:'3.2.7','@types/node':'22.20.1'}};
await writeFile(join(target,'package.json'),JSON.stringify(pkg,null,2)+'\n');
await writeFile(join(target,'tsconfig.json'),JSON.stringify({compilerOptions:{target:'ES2022',module:'NodeNext',moduleResolution:'NodeNext',rootDir:'src',outDir:'dist',strict:true,noUncheckedIndexedAccess:true,skipLibCheck:true},include:['src/**/*.ts']},null,2)+'\n');
console.log('Prepared isolated fixture; no production modules copied.');
