import { AfterViewChecked, Component, ElementRef, Input, NgZone, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import * as firebase from 'firebase/app';
import 'firebase/firestore';

export type EstadoMinuta = 'EN CURSO' | 'PENDIENTE' | 'APROBADO' | 'CERRADO' | 'RECHAZADO';
export type EstadoGuardado = '' | 'pendiente' | 'guardando' | 'guardado' | 'error';

export interface AsistenteMinuta {
  nombre: string;
  cargo: string;
  empresa: string;
  asistencia: string;
}

export interface ItemMinuta {
  alcance: string;
  comentario: string;
  responsable: string;
  fecha: string;
  compromiso: string;
  estado: EstadoMinuta;
}

export interface SeccionMinuta {
  titulo: string;
  items: ItemMinuta[];
}

export interface Minuta {
  numero: number;
  fecha: string;
  proyecto: string;
  mandante: string;
  contacto: string;
  direccion: string;
  codigo: string;
  asistentesMandante: AsistenteMinuta[];
  asistentesTrazas: AsistenteMinuta[];
  secciones: SeccionMinuta[];
}

const COLECCION_MINUTAS = 'minutaReuniones';

@Component({
  selector: 'app-minuta-reuniones',
  templateUrl: './minuta-reuniones.component.html',
  styleUrls: ['./minuta-reuniones.component.css']
})
export class MinutaReunionesComponent implements OnChanges, AfterViewChecked, OnDestroy {
  @Input() idSubProyecto: number;
  @Input() nombreSubProyecto: string;

  readonly estados: EstadoMinuta[] = ['EN CURSO', 'PENDIENTE', 'APROBADO', 'CERRADO', 'RECHAZADO'];
  readonly opcionesAsistencia: string[] = ['Presente', 'Remoto', 'Ausente'];
  readonly seccionesBase: string[] = [
    'Planificación y desarrollo',
    'Calidad',
    'Acreditaciones',
    'Contrataciones o subcontratos',
    'Puntos varios'
  ];

  minutas: Minuta[] = [];
  minutaActual: Minuta = null;
  colapsadas: { [titulo: string]: boolean } = {};

  cargando = false;
  estadoGuardado: EstadoGuardado = '';

  private pendienteAjuste = true;
  private timerGuardado: any = null;
  private minutaPorGuardar: Minuta = null;

  constructor(private el: ElementRef, private zone: NgZone) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.idSubProyecto) {
      this.guardarPendiente();
      this.cargar();
    }
  }

  ngOnDestroy(): void {
    this.guardarPendiente();
  }

  ngAfterViewChecked(): void {
    if (!this.pendienteAjuste) { return; }
    this.pendienteAjuste = false;
    const areas: NodeListOf<HTMLTextAreaElement> =
      this.el.nativeElement.querySelectorAll('textarea.mr-comentario');
    for (let i = 0; i < areas.length; i++) {
      this.ajustarAltura(areas[i]);
    }
  }

  // ===== Firestore =====

  private cargar(): void {
    this.minutas = [];
    this.minutaActual = null;
    this.estadoGuardado = '';
    if (this.idSubProyecto === null || this.idSubProyecto === undefined) { return; }

    this.cargando = true;
    const id = String(this.idSubProyecto);
    firebase.firestore().collection(COLECCION_MINUTAS)
      .where('idSubProyecto', '==', id)
      .get()
      .then(snap => {
        this.zone.run(() => {
          const lista: Minuta[] = [];
          snap.forEach(doc => {
            const d: any = doc.data();
            delete d.idSubProyecto;
            delete d.actualizado;
            lista.push(d as Minuta);
          });
          lista.sort((a, b) => a.numero - b.numero);
          this.minutas = lista;
          this.minutaActual = lista.length ? lista[lista.length - 1] : null;
          this.cargando = false;
          this.pendienteAjuste = true;
        });
      })
      .catch(err => {
        console.error('Error cargando minutas', err);
        this.zone.run(() => {
          this.cargando = false;
          this.estadoGuardado = 'error';
        });
      });
  }

  /** Se llama ante cualquier cambio (inputs vía evento input/change del <section>, y botones). */
  marcarCambios(): void {
    if (!this.minutaActual) { return; }
    if (this.minutaPorGuardar && this.minutaPorGuardar !== this.minutaActual) {
      this.guardarPendiente();
    }
    this.minutaPorGuardar = this.minutaActual;
    this.estadoGuardado = 'pendiente';
    clearTimeout(this.timerGuardado);
    this.timerGuardado = setTimeout(() => this.guardarPendiente(), 1200);
  }

  guardarAhora(): void {
    if (!this.minutaActual) { return; }
    this.minutaPorGuardar = this.minutaActual;
    this.guardarPendiente();
  }

  private guardarPendiente(): void {
    clearTimeout(this.timerGuardado);
    this.timerGuardado = null;
    const minuta = this.minutaPorGuardar;
    this.minutaPorGuardar = null;
    if (!minuta || this.idSubProyecto === null || this.idSubProyecto === undefined) { return; }

    const id = String(this.idSubProyecto);
    const datos = JSON.parse(JSON.stringify(minuta));
    datos.idSubProyecto = id;
    datos.actualizado = new Date().toISOString();

    this.estadoGuardado = 'guardando';
    firebase.firestore().collection(COLECCION_MINUTAS).doc(`${id}_${minuta.numero}`)
      .set(datos)
      .then(() => this.zone.run(() => {
        if (this.estadoGuardado === 'guardando') { this.estadoGuardado = 'guardado'; }
      }))
      .catch(err => {
        console.error('Error guardando minuta', err);
        this.zone.run(() => this.estadoGuardado = 'error');
      });
  }

  // ===== UI =====

  /** Ajusta la altura del comentario a su contenido (define la altura de la fila). */
  ajustarAltura(area: HTMLTextAreaElement): void {
    if (!area) { return; }
    area.style.height = 'auto';
    area.style.height = Math.max(area.scrollHeight + 2, 32) + 'px';
  }

  nuevaMinuta(): void {
    this.guardarPendiente();
    const anterior = this.minutas.length ? this.minutas[this.minutas.length - 1] : null;
    const fecha = this.hoy();
    const minuta: Minuta = {
      numero: anterior ? anterior.numero + 1 : 1,
      fecha,
      proyecto: anterior ? anterior.proyecto : (this.nombreSubProyecto || ''),
      mandante: anterior ? anterior.mandante : '',
      contacto: anterior ? anterior.contacto : '',
      direccion: anterior ? anterior.direccion : '',
      codigo: anterior ? anterior.codigo : '',
      asistentesMandante: anterior
        ? anterior.asistentesMandante.map(a => ({ ...a, asistencia: '' }))
        : [this.asistenteVacio()],
      asistentesTrazas: anterior
        ? anterior.asistentesTrazas.map(a => ({ ...a, asistencia: '' }))
        : [this.asistenteVacio('TRAZAS')],
      secciones: this.seccionesBase.map(titulo => ({ titulo, items: [this.itemVacio(fecha)] }))
    };
    this.minutas = [...this.minutas, minuta];
    this.minutaActual = minuta;
    this.colapsadas = {};
    this.pendienteAjuste = true;
    this.guardarAhora();
  }

  seleccionarMinuta(numero: string | number): void {
    this.guardarPendiente();
    const n = Number(numero);
    this.minutaActual = this.minutas.find(m => m.numero === n) || null;
    this.estadoGuardado = '';
    this.pendienteAjuste = true;
  }

  agregarAsistente(lista: AsistenteMinuta[], empresa = ''): void {
    lista.push(this.asistenteVacio(empresa));
    this.marcarCambios();
  }

  quitarAsistente(lista: AsistenteMinuta[], index: number): void {
    lista.splice(index, 1);
    this.marcarCambios();
  }

  agregarItem(seccion: SeccionMinuta): void {
    seccion.items.push(this.itemVacio(this.minutaActual ? this.minutaActual.fecha : this.hoy()));
    this.colapsadas[seccion.titulo] = false;
    this.pendienteAjuste = true;
    this.marcarCambios();
  }

  quitarItem(seccion: SeccionMinuta, index: number): void {
    seccion.items.splice(index, 1);
    this.pendienteAjuste = true;
    this.marcarCambios();
  }

  toggleSeccion(seccion: SeccionMinuta): void {
    this.colapsadas[seccion.titulo] = !this.colapsadas[seccion.titulo];
    this.pendienteAjuste = true;
  }

  contarEstado(seccion: SeccionMinuta, estado: EstadoMinuta): number {
    return seccion.items.filter(i => i.estado === estado).length;
  }

  totalItems(): number {
    if (!this.minutaActual) { return 0; }
    return this.minutaActual.secciones.reduce((t, s) => t + s.items.length, 0);
  }

  totalEstado(estado: EstadoMinuta): number {
    if (!this.minutaActual) { return 0; }
    return this.minutaActual.secciones.reduce((t, s) => t + this.contarEstado(s, estado), 0);
  }

  claseEstado(estado: EstadoMinuta): string {
    switch (estado) {
      case 'EN CURSO': return 'estado-en-curso';
      case 'PENDIENTE': return 'estado-pendiente';
      case 'APROBADO': return 'estado-aprobado';
      case 'CERRADO': return 'estado-cerrado';
      case 'RECHAZADO': return 'estado-rechazado';
      default: return '';
    }
  }

  claseAsistencia(valor: string): string {
    switch (valor) {
      case 'Presente': return 'asis-presente';
      case 'Remoto': return 'asis-remoto';
      case 'Ausente': return 'asis-ausente';
      default: return '';
    }
  }

  trackByIndex(index: number): number {
    return index;
  }

  private asistenteVacio(empresa = ''): AsistenteMinuta {
    return { nombre: '', cargo: '', empresa, asistencia: '' };
  }

  private itemVacio(fecha: string): ItemMinuta {
    return {
      alcance: '',
      comentario: '',
      responsable: '',
      fecha,
      compromiso: '',
      estado: 'EN CURSO'
    };
  }

  private hoy(): string {
    const d = new Date();
    const mm = ('0' + (d.getMonth() + 1)).slice(-2);
    const dd = ('0' + d.getDate()).slice(-2);
    return `${d.getFullYear()}-${mm}-${dd}`;
  }
}