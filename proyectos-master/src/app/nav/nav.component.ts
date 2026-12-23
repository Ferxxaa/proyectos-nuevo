import { Component, OnInit, AfterViewInit, OnDestroy } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Http, Response, Headers } from '@angular/http';
import { Alert } from 'selenium-webdriver';

@Component({
  selector: 'app-nav',
  templateUrl: './nav.component.html',
  styleUrls: ['./nav.component.css']
})
export class NavComponent implements OnInit, AfterViewInit, OnDestroy {

  isHomeRoute: boolean = false;
  isProyectosRoute: boolean = false;
  isLicitacionesRoute: boolean = false;
  isTareasRoute: boolean = false;
  isCoreRoute: boolean = false;

  //Perfiles
  Sistema: boolean;
  Cliente: boolean;

  //Proyectos
  DirectorProy: boolean;
  CoordinadorProy: boolean;
  SubGerenteProy: boolean;
  Seguridad: boolean;

  //Licitaciones
  DirectorLic: boolean;
  CoordinadorLic: boolean;

  //Finanzas
  Administracion: boolean;
  JefeAdministracion: boolean;
  GerenteAdmin: boolean;

  //Modal de permisos
  mostrarModalPermiso: boolean = false;

  usuario: any = {};
  perfiles: any = [];

  urlBase: string = 'https://back-nest-finanzas-761693669403.us-central1.run.app/api/'
  controlador: string = 'UsuariosPerfiles/'
  urlFull: string = this.urlBase + this.controlador

  // Menú lateral: se abre al pasar el mouse y se cierra al sacarlo
  private menuCerrado: boolean = false;
  private anchoAbierto: number = 0;
  private ajustados: any[] = [];
  private temporizadores: any[] = [];
  private reintentos: any[] = [];
  private barraMenu: any = null;
  private esperaMouse: any = null;
  private elevados: any[] = [];
  private escuchaClick = (e: any) => this.alHacerClick(e);
  private escuchaEntrar = () => this.programarMouse(() => this.asomarMenu(), 80);
  private escuchaSalir = () => this.programarMouse(() => this.ocultarMenu(), 200);

  constructor(private _http: Http, private router: Router) {
    this.Sistema = false;
    this.Cliente = false;
    this.DirectorProy = false;
    this.CoordinadorProy = false;
    this.SubGerenteProy = false;
    this.Seguridad = false;
    this.DirectorLic = false;
    this.CoordinadorLic = false;
    this.Administracion = false;
    this.GerenteAdmin = false;
   }

  ngOnInit() {

    this.updateIsHomeRoute(this.router.url);
    this.updateFromWindowLocation();
    this.router.events.subscribe(event => {
      if (event instanceof NavigationEnd) {
        this.updateIsHomeRoute(event.urlAfterRedirects || event.url);
        this.reajustarContenido();
      }
    });

    if (!localStorage.hasOwnProperty('usuario')) {
      console.log("usuario no logueado");
    } else {
      try {
        this.usuario = JSON.parse(localStorage.usuario);
        this._http.get(this.urlFull + 'GetUsuariosPerfilesByIdUsuario/IdUsuario=' + this.usuario.idUsuario)
          .map((res: Response) => res.json())
          .subscribe(data => {
            console.log('Perfiles del usuario:', data); // <-- temporal, para verificar formato

            data.forEach(element => {
              if (element.idPerfil == 1) this.SubGerenteProy = true;
              if (element.idPerfil == 2) this.DirectorProy = true;
              if (element.idPerfil == 3) this.CoordinadorProy = true;
              if (element.idPerfil == 4) this.Sistema = true;
              if (element.idPerfil == 5 || element.idPerfil == 'Clientes') this.Cliente = true;
              if (element.idPerfil == 7) this.DirectorLic = true;
              if (element.idPerfil == 8) this.CoordinadorLic = true;
              if (element.idPerfil == 9) this.Seguridad = true;
              if (element.idPerfil == 10) this.Administracion = true;
              if (element.idPerfil == 11) this.GerenteAdmin = true;
              if (element.idPerfil == 12) this.JefeAdministracion = true;
            });
          });
      }
      catch (err) {
        console.log(err.message);
      }
    }
  }

  getGerente(){
    return this.SubGerenteProy;
  }

  // Intercepta clics en secciones restringidas para el rol Cliente
  bloquearAcceso(event: Event) {
    if (this.Cliente) {
      event.preventDefault();
      event.stopPropagation();
      this.mostrarModalPermiso = true;
    }
  }

  cerrarModalPermiso() {
    this.mostrarModalPermiso = false;
  }

  private updateIsHomeRoute(url: string) {
    const normalized = (url || '').split('?')[0].split('#')[0];
    this.isHomeRoute = normalized === '/Home' || normalized.startsWith('/Home/');
    
    // Detectar sección de Proyectos (incluye Tablero-Control y Gráfico Estructural)
    this.isProyectosRoute = normalized.includes('/Proyectos-') || 
                            normalized.includes('/Configuracion-') ||
                            normalized.includes('/Tablero-Control') ||
                            normalized.includes('/Proyecto-TableroControl') ||
                            normalized.includes('/Hallazgos-Operacionales') ||
                            normalized.includes('/Proyectos-ReportesHallazgos') ||
                            normalized.includes('/Proyectos-ConsolidadoHallazgos') ||
                            normalized.includes('/Grafico-Estructural') ||
                            normalized.includes('/Validacion-Cierre');
    
    // Detectar sección de Licitaciones
    this.isLicitacionesRoute = normalized.includes('/Licitacion-') || 
                               normalized.includes('/Reporte-Licitaciones');
    
    // Detectar sección de Tareas
    this.isTareasRoute = normalized.includes('/Ver-Tareas') || 
                         normalized.includes('/Calendario-Tareas');

    this.isCoreRoute = normalized.toUpperCase().startsWith('/CORE');
  }

  private updateFromWindowLocation() {
    const currentPath = window.location.pathname;
    
    // Detectar sección de Proyectos desde URL externa (incluye Tablero-Control y Gráfico Estructural)
    if (currentPath.includes('/Proyectos-') || currentPath.includes('/Configuracion-') || currentPath.includes('/Tablero-Control') || currentPath.includes('/Proyecto-TableroControl') || currentPath.includes('/Hallazgos-Operacionales') || currentPath.includes('/Proyectos-ReportesHallazgos') || currentPath.includes('/Proyectos-ConsolidadoHallazgos') || currentPath.includes('/Grafico-Estructural') || currentPath.includes('/Validacion-Cierre')) {
      this.isProyectosRoute = true;
    }
    
    // Detectar sección de Licitaciones desde URL externa
    if (currentPath.includes('/Licitacion-') || currentPath.includes('/Reporte-Licitaciones')) {
      this.isLicitacionesRoute = true;
    }
    
    // Detectar sección de Tareas desde URL externa
    if (currentPath.includes('/Ver-Tareas') || currentPath.includes('/Calendario-Tareas')) {
      this.isTareasRoute = true;
    }

    if (currentPath.toUpperCase().startsWith('/CORE')) {
      this.isCoreRoute = true;
    }
  }

  // ---------- Menú lateral: abrir / cerrar ----------

  ngAfterViewInit() {
    // true = se captura antes que cualquier otro manejador, para no alternar dos veces
    document.addEventListener('click', this.escuchaClick, true);
    // Limpia el modo "fijo" que guardaba una versión anterior
    try { localStorage.removeItem('menuLateralCerrado'); } catch (err) { }
    this.barraMenu = document.getElementById('sidebar');
    if (this.barraMenu) {
      this.barraMenu.addEventListener('mouseenter', this.escuchaEntrar);
      this.barraMenu.addEventListener('mouseleave', this.escuchaSalir);
    }
    // Siempre parte cerrado. Se reintenta por si los estilos aún no terminan de cargar
    this.cerrarMenu();
    this.reintentos = [100, 500, 1500].map(ms => setTimeout(() => this.cerrarMenu(), ms));
  }

  ngOnDestroy() {
    document.removeEventListener('click', this.escuchaClick, true);
    if (this.barraMenu) {
      this.barraMenu.removeEventListener('mouseenter', this.escuchaEntrar);
      this.barraMenu.removeEventListener('mouseleave', this.escuchaSalir);
    }
    clearTimeout(this.esperaMouse);
    this.bajarBarra();
    this.reintentos.forEach(t => clearTimeout(t));
    this.temporizadores.forEach(t => clearTimeout(t));
    this.restaurarContenido();
  }

  private alHacerClick(e: any) {
    const destino: any = e.target;
    if (!destino || !destino.closest) return;
    const barra = document.getElementById('sidebar');
    if (!barra) return;

    // En pantallas táctiles no hay mouse: tocar la barra la abre y tocar afuera la cierra
    if (barra.contains(destino)) {
      this.asomarMenu();
      return;
    }
    const estabaAbierto = barra.classList.contains('menu-asomado');
    this.ocultarMenu();

    // En pantallas chicas la barra está oculta por la plantilla: no se interviene
    if (!this.menuCerrado || !this.esBotonMenu(destino)) return;

    // El botón ☰ solo abre o cierra en el momento, nunca lo deja fijo
    e.preventDefault();
    e.stopPropagation();
    if (!estabaAbierto) this.asomarMenu();
  }

  private esBotonMenu(destino: any): boolean {
    if (destino.closest('#nav-state-toggle, #nav-collapse-toggle')) return true;
    if (!destino.closest('app-header, header, .page-controls, .navbar')) return false;
    const iconos = '.fa-bars, .fa-navicon, .fa-reorder, .fa-align-justify, .glyphicon-menu-hamburger';
    if (destino.closest(iconos)) return true;
    const boton: any = destino.closest('a, button');
    return !!(boton && boton.querySelector(iconos));
  }

  private programarMouse(accion: any, ms: number) {
    clearTimeout(this.esperaMouse);
    this.esperaMouse = setTimeout(accion, ms);
  }

  // Abre por encima del contenido. Si la plantilla lo tapa igual, corre el contenido hacia el lado
  private asomarMenu() {
    if (!this.menuCerrado || !this.barraMenu || this.barraMenu.classList.contains('menu-asomado')) return;
    this.barraMenu.classList.add('menu-asomado');
    this.barraMenu.classList.remove('menu-cerrado');
    this.elevarBarra();
    if (!this.barraVisible()) {
      this.ajustados.slice().reverse().forEach(a => this.ponerPosicion(a.el, a.original));
    }
  }

  private elevarBarra() {
    for (let el = this.barraMenu; el && el !== document.body; el = el.parentElement) {
      if (this.ajustados.some(a => el.contains(a.el))) break;
      const estilo = window.getComputedStyle(el);
      const conPosicion = estilo.position !== 'static';
      const conTransform = !!estilo.transform && estilo.transform !== 'none';
      if (el !== this.barraMenu && !conPosicion && !conTransform) continue;
      this.elevados.push({ el: el, posicion: el.style.position, z: el.style.zIndex });
      if (!conPosicion) el.style.position = 'relative';
      el.style.zIndex = '1030';
    }
  }

  // Revisa que el borde derecho del menú no esté debajo de otra cosa
  private barraVisible(): boolean {
    const x = this.anchoAbierto - 10 - window.pageXOffset;
    return [0.03, 0.25, 0.5, 0.75].every(parte => {
      const el = document.elementFromPoint(x, window.innerHeight * parte);
      return !!el && this.barraMenu.contains(el);
    });
  }

  private ocultarMenu() {
    if (!this.menuCerrado || !this.barraMenu) return;
    if (!this.barraMenu.classList.contains('menu-asomado')) return;
    this.bajarBarra();
    this.barraMenu.classList.add('menu-cerrado');
    this.barraMenu.classList.remove('menu-asomado');
    this.ajustados.forEach(a => this.ponerPosicion(a.el, a.cerrado));
    this.reajustarContenido();
  }

  private bajarBarra() {
    this.elevados.forEach(a => {
      a.el.style.position = a.posicion;
      a.el.style.zIndex = a.z;
    });
    this.elevados = [];
  }

  private cerrarMenu() {
    const barra = this.barraMenu;
    if (!barra || this.menuCerrado) return;
    const ancho = barra.getBoundingClientRect().right;
    if (ancho < 100) return;
    this.anchoAbierto = ancho;
    this.menuCerrado = true;
    barra.classList.add('menu-cerrado');
    this.reajustarContenido();
  }

  // Se repite un poco después porque las pantallas terminan de dibujarse más tarde
  private reajustarContenido() {
    if (!this.menuCerrado) return;
    this.temporizadores.forEach(t => clearTimeout(t));
    this.moverContenido();
    this.temporizadores = [0, 300, 1000].map(ms => setTimeout(() => this.moverContenido(), ms));
  }

  // Corre hacia la izquierda lo que quedó dejando el espacio del menú abierto
  private moverContenido() {
    const barra = document.getElementById('sidebar');
    if (!this.menuCerrado || !barra) return;
    const diferencia = this.anchoAbierto - barra.getBoundingClientRect().right;
    if (diferencia <= 0) return;

    const encontrados: any[] = [];
    const revisar = (el: any, nivel: number) => {
      if (el === barra || nivel > 14) return;
      const estilo = window.getComputedStyle(el);
      if (estilo.display === 'none') return;
      const caja = el.getBoundingClientRect();
      if (estilo.display !== 'inline' && caja.width >= 300) {
        if (Math.abs(caja.left + window.pageXOffset - this.anchoAbierto) <= 2) { encontrados.push(el); return; }
        if (caja.left + window.pageXOffset > this.anchoAbierto + 2) return;
      }
      for (let i = 0; i < el.children.length; i++) revisar(el.children[i], nivel + 1);
    };
    for (let i = 0; i < document.body.children.length; i++) revisar(document.body.children[i], 0);

    encontrados.forEach(el => {
      // Si la plantilla lo corre con "left", se quita de ahí: con margen quedaría salido por la derecha
      const estilo = window.getComputedStyle(el);
      const izquierda = estilo.position === 'relative' ? Math.max(0, parseFloat(estilo.left) || 0) : 0;
      const quitar = Math.min(izquierda, diferencia);
      const margen = parseFloat(estilo.marginLeft) || 0;
      const cerrado = {
        'left': quitar ? (izquierda - quitar) + 'px' : '',
        'margin-left': diferencia > quitar ? (margen - (diferencia - quitar)) + 'px' : ''
      };
      const original = { 'left': el.style.left, 'margin-left': el.style.marginLeft };
      this.ajustados.push({ el: el, original: original, cerrado: cerrado, transicion: el.style.transition });
      el.style.transition = 'none';
      this.ponerPosicion(el, cerrado);
    });
  }

  private ponerPosicion(el: any, valores: any) {
    Object.keys(valores).forEach(propiedad => {
      el.style.removeProperty(propiedad);
      if (valores[propiedad]) el.style.setProperty(propiedad, valores[propiedad], 'important');
    });
  }

  private restaurarContenido() {
    // Al revés, por si un mismo elemento se ajustó más de una vez
    this.ajustados.reverse().forEach(a => {
      this.ponerPosicion(a.el, a.original);
      a.el.style.transition = a.transicion;
    });
    this.ajustados = [];
  }

}