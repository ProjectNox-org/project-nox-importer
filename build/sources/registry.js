import { NexusAdapter } from './nexus/nexus-adapter.js';
import { MangaFlixAdapter } from './mangaflix/mangaflix-adapter.js';
import { ManhastroAdapter } from './manhastro/manhastro-adapter.js';
import { MangoToonsAdapter } from './mangotoons/mangotoons-adapter.js';
import { HanamiHeavenAdapter } from './hanamiheaven/hanamiheaven-adapter.js';
import { HipercoolAdapter } from './hipercool/hipercool-adapter.js';
import { InstaHentaiAdapter } from './instahentai/instahentai-adapter.js';
import { TaimuMangasAdapter } from './taimumangas/taimumangas-adapter.js';
import { EuphoriaScanAdapter } from './euphoriascan/euphoriascan-adapter.js';
import { FleurBlancheAdapter } from './fleurblanche/fleurblanche-adapter.js';
import { LittleTyrantAdapter } from './littletyrant/littletyrant-adapter.js';
import { MangaLivreToAdapter } from './mangalivreto/mangalivreto-adapter.js';
import { MonteTaiAdapter } from './montetai/montetai-adapter.js';
import { NebulosaScanAdapter } from './nebulosascan/nebulosascan-adapter.js';
import { NocturneSummerAdapter } from './nocturnesummer/nocturnesummer-adapter.js';
import { TankouHentaiAdapter } from './tankouhentai/tankouhentai-adapter.js';
import { CafeComYaoiAdapter } from './cafecomyaoi/cafecomyaoi-adapter.js';
import { HotCabaretScanAdapter } from './hotcabaretscan/hotcabaretscan-adapter.js';
import { BorutoExplorerAdapter } from './borutoexplorer/borutoexplorer-adapter.js';
import { CovenScanAdapter } from './covenscan/covenscan-adapter.js';
import { KamiSamaExplorerAdapter } from './kamisamaexplorer/kamisamaexplorer-adapter.js';
import { MrTenzusAdapter } from './mrtenzus/mrtenzus-adapter.js';
import { NinjaScanAdapter } from './ninjascan/ninjascan-adapter.js';
import { ApeComicsAdapter } from './apecomics/apecomics-adapter.js';
import { PizzariaScanAdapter } from './pizzariascan/pizzariascan-adapter.js';
import { MangaOnlineTvAdapter } from './mangaonlinetv/mangaonlinetv-adapter.js';
import { PinkRosaAdapter } from './pinkrosa/pinkrosa-adapter.js';
import { GalaxScanlatorAdapter } from './galaxscanlator/galaxscanlator-adapter.js';
import { ApenasUmaFaAdapter } from './apenasumafa/apenasumafa-adapter.js';
import { Ler999Adapter } from './ler999/ler999-adapter.js';
import { MaidScanAdapter } from './maidscan/maidscan-adapter.js';
import { HentaiHomeAdapter } from './hentaihome/hentaihome-adapter.js';
import { MundoHentaiAdapter } from './mundohentai/mundohentai-adapter.js';
import { HentaiSeasonAdapter } from './hentaiseason/hentaiseason-adapter.js';
import { HentaiTecaAdapter } from './hentaiteca/hentaiteca-adapter.js';
import { HentaiTokyoAdapter } from './hentaitokyo/hentaitokyo-adapter.js';
import { UniversoHentaiAdapter } from './universohentai/universohentai-adapter.js';
import { HentaiFusionAdapter } from './hentaifusion/hentaifusion-adapter.js';
import { ZettaHqAdapter } from './zettahq/zettahq-adapter.js';
import { NHentaiBrAdapter } from './nhentaibr/nhentaibr-adapter.js';
import { BrasilHentaiAdapter } from './brasilhentai/brasilhentai-adapter.js';
import { BRScansAdapter } from './brscans/brscans-adapter.js';
import { ImperioDaBritanniaAdapter } from './imperiodabritannia/imperiodabritannia-adapter.js';
import { MediocreToonsAdapter } from './mediocretoons/mediocretoons-adapter.js';
import { AnimyAdapter } from './animy/animy-adapter.js';
import { NeoToonsAdapter } from './neotoons/neotoons-adapter.js';
import { HipertoonAdapter } from './hipertoon/hipertoon-adapter.js';
import { EgoToonsAdapter } from './egotoons/egotoons-adapter.js';
import { ZinnesAdapter } from './zinnes/zinnes-adapter.js';
import { CeriseScansAdapter } from './cerisescans/cerisescans-adapter.js';
import { DropeScanAdapter } from './dropescan/dropescan-adapter.js';
import { ToonBrAdapter } from './toonbr/toonbr-adapter.js';
import { SukiMangasAdapter } from './sukimangas/sukimangas-adapter.js';
import { HQNowAdapter } from './hqnow/hqnow-adapter.js';
import { ReinoMangaAdapter } from './reinomanga/reinomanga-adapter.js';
import { GoMangasAdapter } from './gomangas/gomangas-adapter.js';
import { LerMangaOnlineAdapter } from './lermangaonline/lermangaonline-adapter.js';
import { FenixProjectAdapter } from './fenixproject/fenixproject-adapter.js';
import { JonDominguesAdapter } from './jondomingues/jondomingues-adapter.js';
import { TraducoesDoLipeAdapter } from './traducoesdolipe/traducoesdolipe-adapter.js';
import { QuadrinhosDeSexoAdapter } from './quadrinhosdesexo/quadrinhosdesexo-adapter.js';
import { LapkzoneAdapter } from './lapkzone/lapkzone-adapter.js';
import { HentaiDaTiaAdapter } from './hentaidatia/hentaidatia-adapter.js';
import { HqDeSexoAdapter } from './hqdesexo/hqdesexo-adapter.js';
import { HoraHentaiAdapter } from './horahentai/horahentai-adapter.js';
export class SourceRegistry {
    adapters = new Map();
    constructor(rateLimiter) {
        if (rateLimiter) {
            // Register all supported adapters
            this.register(new NexusAdapter(rateLimiter));
            this.register(new MangaFlixAdapter(rateLimiter));
            this.register(new ManhastroAdapter(rateLimiter));
            this.register(new MangoToonsAdapter(rateLimiter));
            // Register general PT-BR sources
            this.register(new TaimuMangasAdapter(rateLimiter));
            this.register(new EuphoriaScanAdapter(rateLimiter));
            this.register(new FleurBlancheAdapter(rateLimiter));
            this.register(new LittleTyrantAdapter(rateLimiter));
            this.register(new MangaLivreToAdapter(rateLimiter));
            this.register(new MonteTaiAdapter(rateLimiter));
            this.register(new NebulosaScanAdapter(rateLimiter));
            this.register(new NocturneSummerAdapter(rateLimiter));
            this.register(new BorutoExplorerAdapter(rateLimiter));
            this.register(new CovenScanAdapter(rateLimiter));
            this.register(new KamiSamaExplorerAdapter(rateLimiter));
            this.register(new MrTenzusAdapter(rateLimiter));
            this.register(new NinjaScanAdapter(rateLimiter));
            this.register(new ApeComicsAdapter(rateLimiter));
            this.register(new PizzariaScanAdapter(rateLimiter));
            this.register(new MangaOnlineTvAdapter(rateLimiter));
            this.register(new PinkRosaAdapter(rateLimiter));
            this.register(new GalaxScanlatorAdapter(rateLimiter));
            this.register(new ApenasUmaFaAdapter(rateLimiter));
            this.register(new Ler999Adapter(rateLimiter));
            this.register(new MaidScanAdapter(rateLimiter));
            this.register(new BRScansAdapter(rateLimiter));
            this.register(new ImperioDaBritanniaAdapter(rateLimiter));
            this.register(new MediocreToonsAdapter(rateLimiter));
            this.register(new AnimyAdapter(rateLimiter));
            this.register(new NeoToonsAdapter(rateLimiter));
            this.register(new HipertoonAdapter(rateLimiter));
            this.register(new EgoToonsAdapter(rateLimiter));
            this.register(new ZinnesAdapter(rateLimiter));
            this.register(new CeriseScansAdapter(rateLimiter));
            this.register(new DropeScanAdapter(rateLimiter));
            this.register(new ToonBrAdapter(rateLimiter));
            this.register(new SukiMangasAdapter(rateLimiter));
            this.register(new HQNowAdapter(rateLimiter));
            this.register(new ReinoMangaAdapter(rateLimiter));
            this.register(new GoMangasAdapter(rateLimiter));
            this.register(new LerMangaOnlineAdapter(rateLimiter));
            this.register(new FenixProjectAdapter(rateLimiter));
            this.register(new JonDominguesAdapter(rateLimiter));
            this.register(new TraducoesDoLipeAdapter(rateLimiter));
            // Register adult sources (+18 / Adulto / Yaoi / Hentai)
            this.register(new HanamiHeavenAdapter(rateLimiter));
            this.register(new HipercoolAdapter(rateLimiter));
            this.register(new InstaHentaiAdapter(rateLimiter));
            this.register(new TankouHentaiAdapter(rateLimiter));
            this.register(new CafeComYaoiAdapter(rateLimiter));
            this.register(new HotCabaretScanAdapter(rateLimiter));
            this.register(new HentaiHomeAdapter(rateLimiter));
            this.register(new MundoHentaiAdapter(rateLimiter));
            this.register(new HentaiSeasonAdapter(rateLimiter));
            this.register(new HentaiTecaAdapter(rateLimiter));
            this.register(new HentaiTokyoAdapter(rateLimiter));
            this.register(new UniversoHentaiAdapter(rateLimiter));
            this.register(new HentaiFusionAdapter(rateLimiter));
            this.register(new ZettaHqAdapter(rateLimiter));
            this.register(new NHentaiBrAdapter(rateLimiter));
            this.register(new BrasilHentaiAdapter(rateLimiter));
            this.register(new QuadrinhosDeSexoAdapter(rateLimiter));
            this.register(new LapkzoneAdapter(rateLimiter));
            this.register(new HentaiDaTiaAdapter(rateLimiter));
            this.register(new HqDeSexoAdapter(rateLimiter));
            this.register(new HoraHentaiAdapter(rateLimiter));
        }
    }
    register(adapter) {
        this.adapters.set(adapter.id, adapter);
        // Register helpful canonical aliases
        if (adapter.id === 'nexus') {
            this.adapters.set('nexus_mangas', adapter);
            this.adapters.set('nexusmangas', adapter);
            this.adapters.set('nexus_toons', adapter);
            this.adapters.set('nexustoons', adapter);
        }
        if (adapter.id === 'hanamiheaven') {
            this.adapters.set('noindexscan', adapter);
        }
        if (adapter.id === 'mediocretoons') {
            this.adapters.set('mediocre', adapter);
            this.adapters.set('mediocrescan', adapter);
            this.adapters.set('laranjatoons', adapter);
        }
        if (adapter.id === 'cerisescans') {
            this.adapters.set('loverstoon', adapter);
        }
    }
    clear() {
        this.adapters.clear();
    }
    get(id) {
        return this.adapters.get(id);
    }
    getAll() {
        return Array.from(new Set(this.adapters.values()));
    }
}
