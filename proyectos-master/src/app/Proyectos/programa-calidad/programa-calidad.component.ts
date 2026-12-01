import { Component, EventEmitter, HostListener, Input, NgZone, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { firestoreDB } from '../../firebase-init';
import { getFeriadosChile } from '../estadisticas-hh/control-asistencia.component';

const COLECCION_PROGRAMA = 'programaCalidad';

/** '' = vacío · 'P' = programada · '1' = cumplida · 'NR' = no realizada · 'NA' = no aplica */
export type EstadoDia = '' | 'P' | '1' | 'NR' | 'NA';

/** Flujo (igual que Programa SSO/MA): borrador → pendiente de validación → validado */
export type FasePrograma = 'borrador' | 'pendiente' | 'validado';

export type EstadoGuardado = '' | 'pendiente' | 'guardando' | 'guardado' | 'error';

export interface ActividadCalidad {
  nombre: string;
  frecuencia: string;
  dias: { [dia: number]: EstadoDia };
}

export interface GrupoCalidad {
  titulo: string;
  actividades: ActividadCalidad[];
}

export interface HistorialPrograma {
  accion: string;
  usuario: string;
  fecha: string;
  comentario: string;
}

export interface ProgramaCalidad {
  mes: string;            // 'YYYY-MM'
  obra: string;
  codigo: string;
  version: string;
  elaboradoPor: string;
  feriados: number[];
  feriadosChile?: boolean; // true = ya se cargaron los feriados de Chile del mes
  grupos: GrupoCalidad[];
  estado: FasePrograma;
  programadoPor: string;
  fechaProgramado: string;
  validadoPor: string;
  fechaValidado: string;
  historial: HistorialPrograma[];
}

export interface DiaMes {
  numero: number;
  letra: string;
  finDeSemana: boolean;
  hoy: boolean;
}

export interface ResumenCalidad {
  programadas: number;
  cumplidas: number;
  noRealizadas: number;
}

interface HerramientaDia {
  valor: EstadoDia;
  etiqueta: string;
  texto: string;
  clase: string;
  icono: string;
}

interface Confirmacion {
  titulo: string;
  mensaje: string;
  textoBoton: string;
  tipo: string;            // 'primario' | 'exito' | 'peligro'
  pedirComentario: boolean;
  accion: (comentario: string) => void;
}

@Component({
  selector: 'app-programa-calidad',
  templateUrl: './programa-calidad.component.html',
  styleUrls: ['./programa-calidad.component.css']
})
export class ProgramaCalidadComponent implements OnChanges, OnDestroy {
  // Mismos inputs que app-programa-sso
  @Input() idSubProyecto: any;
  @Input() nombreSubProyecto: string = '';
  @Input() editable: boolean = true;       // false = cliente / solo lectura
  @Input() puedeValidar: boolean = false;  // Director de Proyecto o Sub-gerente
  /** Opcional: avisa al padre cada vez que cambia algo (el guardado en Firestore lo hace el componente). */
  @Output() programasChange = new EventEmitter<ProgramaCalidad[]>();

  titulo = 'Programa de Calidad';

  programas: ProgramaCalidad[] = [];
  programaActual: ProgramaCalidad = null;
  /** Año y mes seleccionados en las pestañas ('YYYY-MM'). */
  anio: number = new Date().getFullYear();
  mesSeleccionado: string = '';
  dias: DiaMes[] = [];
  herramienta: EstadoDia = 'P';

  cargando = false;
  estadoGuardado: EstadoGuardado = '';
  mensajeError = '';
  erroresProgramacion: string[] = [];
  confirmacion: Confirmacion = null;
  comentarioConfirmacion = '';
  verHistorial = false;

  private readonly herrProgramacion: HerramientaDia[] = [
    { valor: 'P', etiqueta: 'Programada', texto: '', clase: 'dia-p', icono: '' },
    { valor: 'NA', etiqueta: 'No aplica', texto: 'NA', clase: 'dia-na', icono: '' },
    { valor: '', etiqueta: 'Borrar', texto: '', clase: 'dia-borrar', icono: 'fa-eraser' }
  ];

  private readonly herrControl: HerramientaDia[] = [
    { valor: '1', etiqueta: 'Cumplida', texto: '1', clase: 'dia-ok', icono: '' },
    { valor: 'NR', etiqueta: 'No realizada', texto: 'NR', clase: 'dia-nr', icono: '' },
    { valor: 'P', etiqueta: 'Pendiente', texto: '', clase: 'dia-p', icono: '' }
  ];

  readonly frecuencias: string[] = [
    'DIARIO', 'SEMANAL', 'MENSUAL', 'SEGÚN NECESIDADES', 'ENTREGA SECTOR', 'SEGÚN EETT', 'POR TURNO'
  ];

  /** Opciones del selector; si la actividad trae una frecuencia antigua que no está en la lista, se agrega para no perderla. */
  opcionesFrecuencia(actividad: ActividadCalidad): string[] {
    const actual = actividad && actividad.frecuencia ? actividad.frecuencia : '';
    return actual && this.frecuencias.indexOf(actual) < 0 ? this.frecuencias.concat([actual]) : this.frecuencias;
  }

  private readonly letras = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
  readonly meses = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];

  private pintando = false;
  private valorArrastre: EstadoDia = '';
  private timerGuardado: any = null;
  private programaPorGuardar: ProgramaCalidad = null;

  private usuarioActual = '';

  constructor(private zone: NgZone) {
    // Mismo origen del nombre que usa Programa SSO/MA
    try {
      const u = JSON.parse(localStorage.getItem('usuario') || '{}');
      this.usuarioActual = u.nombreUsuario || u.nombre || u.usuario || '';
    } catch (e) {
      this.usuarioActual = '';
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.idSubProyecto) {
      this.guardarPendiente();
      this.cargar();
    }
  }

  ngOnDestroy(): void {
    this.guardarPendiente();
  }

  // ===== Permisos =====

  /** Cliente / sin permiso de edición: solo mira. */
  get soloLectura(): boolean {
    return !this.editable;
  }

  /** Gestiones, actividades, frecuencias y feriados solo se tocan en la fase de programación. */
  get puedeEditarEstructura(): boolean {
    return !this.soloLectura && !!this.programaActual && this.programaActual.estado === 'borrador';
  }

  get herramientas(): HerramientaDia[] {
    if (!this.programaActual || this.soloLectura) { return []; }
    if (this.programaActual.estado === 'borrador') { return this.herrProgramacion; }
    if (this.programaActual.estado === 'validado') { return this.herrControl; }
    return [];
  }

  /** En programación se marca cualquier día; ya validado, solo los días programados. */
  puedeMarcar(valor: EstadoDia): boolean {
    if (this.soloLectura || !this.programaActual) { return false; }
    const fase = this.programaActual.estado;
    if (fase === 'borrador') { return true; }
    if (fase === 'validado') { return valor === 'P' || valor === '1' || valor === 'NR'; }
    return false;
  }

  // ===== Firestore =====

  private get tieneId(): boolean {
    return this.idSubProyecto !== null && this.idSubProyecto !== undefined && String(this.idSubProyecto) !== '';
  }

  private mostrarError(contexto: string, err: any): void {
    console.error('[programa-calidad] ' + contexto, err);
    const detalle = err && err.message ? err.message : String(err);
    this.estadoGuardado = 'error';
    this.mensajeError = `${contexto}: ${detalle}`;
  }

  private cargar(): void {
    this.programas = [];
    this.setActual(null);
    this.mesSeleccionado = this.mesHoy();
    this.anio = new Date().getFullYear();
    this.estadoGuardado = '';
    this.mensajeError = '';
    if (!this.tieneId) { return; }

    this.cargando = true;
    const id = String(this.idSubProyecto);
    let consulta: Promise<any>;
    try {
      consulta = firestoreDB.collection(COLECCION_PROGRAMA)
        .where('idSubProyecto', '==', id)
        .get();
    } catch (err) {
      this.cargando = false;
      this.mostrarError('No se pudo conectar a Firestore', err);
      return;
    }
    consulta
      .then((snap: any) => {
        this.zone.run(() => {
          const lista: ProgramaCalidad[] = [];
          snap.forEach((doc: any) => {
            const d: any = doc.data();
            delete d.idSubProyecto;
            delete d.actualizado;
            delete d.nombreSubProyecto;
            lista.push(this.completar(d));
          });
          lista.sort((a, b) => a.mes.localeCompare(b.mes));
          this.programas = lista;
          // Parte en el mes actual (tenga o no programa), como el Programa SSO
          this.irAMes(this.mesHoy());
          this.cargando = false;
        });
      })
      .catch((err: any) => {
        this.zone.run(() => {
          this.cargando = false;
          this.mostrarError('Error al cargar el programa', err);
        });
      });
  }

  /** Rellena campos que no existían en documentos antiguos. */
  private completar(d: any): ProgramaCalidad {
    if (!d.feriados) { d.feriados = []; }
    // Programas creados antes de la carga automática: se suman una vez los feriados de Chile del mes
    if (!d.feriadosChile && d.mes) {
      this.feriadosDelMes(d.mes).forEach((f: number) => { if (d.feriados.indexOf(f) < 0) { d.feriados.push(f); } });
      d.feriados.sort((x: number, y: number) => x - y);
      d.feriadosChile = true;
    }
    if (!d.grupos) { d.grupos = []; }
    if (!d.estado) { d.estado = 'borrador'; }
    if (!d.historial) { d.historial = []; }
    if (!d.programadoPor) { d.programadoPor = ''; }
    if (!d.fechaProgramado) { d.fechaProgramado = ''; }
    if (!d.validadoPor) { d.validadoPor = ''; }
    if (!d.fechaValidado) { d.fechaValidado = ''; }
    return d as ProgramaCalidad;
  }

  guardarAhora(): void {
    if (!this.programaActual) { return; }
    this.programaPorGuardar = this.programaActual;
    this.guardarPendiente();
  }

  private programarGuardado(): void {
    if (!this.programaActual || this.soloLectura) { return; }
    if (this.programaPorGuardar && this.programaPorGuardar !== this.programaActual) {
      this.guardarPendiente();
    }
    this.programaPorGuardar = this.programaActual;
    this.estadoGuardado = 'pendiente';
    clearTimeout(this.timerGuardado);
    this.timerGuardado = setTimeout(() => this.guardarPendiente(), 1200);
  }

  private guardarPendiente(): void {
    clearTimeout(this.timerGuardado);
    this.timerGuardado = null;
    const programa = this.programaPorGuardar;
    this.programaPorGuardar = null;
    if (!programa) { return; }

    if (!this.tieneId) {
      this.mostrarError('No se guardó', 'el componente no recibió [idSubProyecto]. Copia en <app-programa-calidad> los mismos atributos que tiene <app-programa-sso>.');
      return;
    }

    const id = String(this.idSubProyecto);
    const datos = JSON.parse(JSON.stringify(programa));
    datos.idSubProyecto = id;
    datos.nombreSubProyecto = this.nombreSubProyecto || '';
    datos.actualizado = new Date().toISOString();

    this.estadoGuardado = 'guardando';
    this.mensajeError = '';
    let escritura: Promise<any>;
    try {
      escritura = firestoreDB.collection(COLECCION_PROGRAMA).doc(`${id}_${programa.mes}`).set(datos);
    } catch (err) {
      this.mostrarError('No se pudo conectar a Firestore', err);
      return;
    }
    escritura
      .then(() => this.zone.run(() => {
        if (this.estadoGuardado === 'guardando') {
          this.estadoGuardado = 'guardado';
          // como en el Programa SSO: el aviso "Guardado" se oculta solo
          setTimeout(() => { if (this.estadoGuardado === 'guardado') { this.estadoGuardado = ''; } }, 2500);
        }
      }))
      .catch((err: any) => this.zone.run(() => this.mostrarError('Error al guardar en Firestore', err)));
  }

  // ===== Programas / meses =====

  // ----- Pestañas de meses -----

  claveMes(indice: number): string {
    return `${this.anio}-${('0' + (indice + 1)).slice(-2)}`;
  }

  tieneMes(indice: number): boolean {
    const clave = this.claveMes(indice);
    return this.programas.some(p => p.mes === clave);
  }

  esMesSeleccionado(indice: number): boolean {
    return this.mesSeleccionado === this.claveMes(indice);
  }

  esMesActual(indice: number): boolean {
    return this.claveMes(indice) === this.mesHoy();
  }

  seleccionarMesTab(indice: number): void {
    this.irAMes(this.claveMes(indice));
  }

  cambiarAnio(delta: number): void {
    const mesNum = this.mesSeleccionado ? Number(this.mesSeleccionado.split('-')[1]) : new Date().getMonth() + 1;
    this.anio += delta;
    this.irAMes(`${this.anio}-${('0' + mesNum).slice(-2)}`);
  }

  /** Muestra el programa del mes ('YYYY-MM') o el aviso para crearlo. */
  private irAMes(mes: string): void {
    if (!mes) { return; }
    this.guardarPendiente();
    this.mesSeleccionado = mes;
    this.anio = Number(mes.split('-')[0]);
    this.setActual(this.programas.find(p => p.mes === mes) || null);
    this.estadoGuardado = '';
  }

  /** Crea el programa del mes seleccionado copiando las actividades del mes anterior (o la plantilla base). */
  crearProgramaMes(): void {
    const mes = this.mesSeleccionado || this.mesHoy();
    if (this.soloLectura || this.programas.some(p => p.mes === mes)) { return; }
    const programa = this.nuevoPrograma(mes);
    this.programas = [...this.programas, programa].sort((a, b) => a.mes.localeCompare(b.mes));
    this.setActual(programa);
    this.estadoGuardado = '';
    this.notificar();
  }

  private setActual(programa: ProgramaCalidad): void {
    this.programaActual = programa;
    this.dias = programa ? this.calcularDias(programa.mes) : [];
    this.erroresProgramacion = [];
    this.verHistorial = false;
    this.ajustarHerramienta();
  }

  private ajustarHerramienta(): void {
    const fase = this.programaActual ? this.programaActual.estado : 'borrador';
    this.herramienta = fase === 'validado' ? '1' : 'P';
  }

  /** Copia actividades y datos del último programa (sin marcas); si no hay, usa la plantilla base. */
  private nuevoPrograma(mes: string): ProgramaCalidad {
    // Copia del último programa anterior a ese mes; si no hay, del más cercano
    const previos = this.programas.filter(p => p.mes < mes);
    const anterior = previos.length ? previos[previos.length - 1] : (this.programas.length ? this.programas[0] : null);
    return {
      mes,
      obra: anterior ? anterior.obra : (this.nombreSubProyecto || ''),
      codigo: anterior ? anterior.codigo : 'REG-10.B-08b',
      version: anterior ? anterior.version : '02',
      elaboradoPor: anterior ? anterior.elaboradoPor : 'Área de Calidad',
      feriados: this.feriadosDelMes(mes),
      feriadosChile: true,
      grupos: anterior
        ? anterior.grupos.map(g => ({
            titulo: g.titulo,
            actividades: g.actividades.map(a => ({ nombre: a.nombre, frecuencia: a.frecuencia, dias: {} }))
          }))
        : this.plantillaBase(),
      estado: 'borrador',
      programadoPor: '',
      fechaProgramado: '',
      validadoPor: '',
      fechaValidado: '',
      historial: []
    };
  }

  // ===== Flujo: programar → validar → controlar =====

  solicitarGuardarProgramacion(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'borrador' || this.soloLectura) { return; }

    this.erroresProgramacion = this.validarProgramacion(p);
    if (this.erroresProgramacion.length) { return; }

    const sinDias = this.actividadesSinDias(p);
    this.abrirConfirmacion({
      titulo: 'Guardar programación',
      mensaje: `La programación de ${this.nombreMes(p.mes)} quedará enviada a validación de un Director de Proyecto o Sub-gerente. `
        + 'Después no se podrá modificar, a menos que la devuelvan o la reabran.'
        + (sinDias ? ` Ojo: hay ${sinDias} actividad(es) sin días marcados.` : ''),
      textoBoton: 'Guardar programación',
      tipo: 'primario',
      pedirComentario: false,
      accion: () => {
        p.estado = 'pendiente';
        p.programadoPor = this.nombreUsuario();
        p.fechaProgramado = new Date().toISOString();
        p.validadoPor = '';
        p.fechaValidado = '';
        this.registrar(p, 'Programación guardada y enviada a validación', '');
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  solicitarValidar(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'pendiente' || !this.puedeValidar) { return; }
    this.abrirConfirmacion({
      titulo: 'Validar programación',
      mensaje: `Se validará la programación de ${this.nombreMes(p.mes)}. Desde ahora solo se podrá marcar el cumplimiento de los días programados.`,
      textoBoton: 'Validar',
      tipo: 'exito',
      pedirComentario: true,
      accion: comentario => {
        p.estado = 'validado';
        p.validadoPor = this.nombreUsuario();
        p.fechaValidado = new Date().toISOString();
        this.registrar(p, 'Programación validada', comentario);
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  solicitarDevolver(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'pendiente' || !this.puedeValidar) { return; }
    this.abrirConfirmacion({
      titulo: 'Rechazar programación',
      mensaje: 'La programación vuelve a borrador para que la corrijan y la envíen de nuevo.',
      textoBoton: 'Rechazar',
      tipo: 'peligro',
      pedirComentario: true,
      accion: comentario => {
        p.estado = 'borrador';
        this.registrar(p, 'Programación rechazada', comentario);
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  solicitarReabrir(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'validado' || !this.puedeValidar) { return; }
    this.abrirConfirmacion({
      titulo: 'Reabrir programación',
      mensaje: 'La programación vuelve a quedar editable y deberá validarse de nuevo. Las marcas de cumplimiento ya hechas se mantienen.',
      textoBoton: 'Reabrir',
      tipo: 'peligro',
      pedirComentario: true,
      accion: comentario => {
        p.estado = 'borrador';
        p.validadoPor = '';
        p.fechaValidado = '';
        this.registrar(p, 'Programación reabierta', comentario);
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  private validarProgramacion(p: ProgramaCalidad): string[] {
    const errores: string[] = [];
    let programados = 0;
    p.grupos.forEach((g, gi) => {
      if (!(g.titulo || '').trim()) { errores.push(`La gestión ${gi + 1} no tiene nombre.`); }
      g.actividades.forEach((a, ai) => {
        if (!(a.nombre || '').trim()) { errores.push(`La actividad ${gi + 1}.${ai + 1} no tiene nombre.`); }
        programados += this.resumenActividad(a).programadas;
      });
    });
    if (!programados) { errores.push('No hay ningún día programado.'); }
    return errores;
  }

  private actividadesSinDias(p: ProgramaCalidad): number {
    let n = 0;
    p.grupos.forEach(g => g.actividades.forEach(a => {
      const tiene = this.dias.some(d => !!a.dias[d.numero]);
      if (!tiene) { n++; }
    }));
    return n;
  }

  private registrar(p: ProgramaCalidad, accion: string, comentario: string): void {
    p.historial.push({ accion, usuario: this.nombreUsuario(), fecha: new Date().toISOString(), comentario: comentario || '' });
  }

  // ===== Popup de confirmación =====

  private abrirConfirmacion(c: Confirmacion): void {
    this.comentarioConfirmacion = '';
    this.confirmacion = c;
  }

  aceptarConfirmacion(): void {
    const c = this.confirmacion;
    const comentario = (this.comentarioConfirmacion || '').trim();
    this.confirmacion = null;
    this.comentarioConfirmacion = '';
    if (c) { c.accion(comentario); }
  }

  cancelarConfirmacion(): void {
    this.confirmacion = null;
    this.comentarioConfirmacion = '';
  }

  // ===== Grupos / actividades =====

  agregarGrupo(): void {
    if (!this.puedeEditarEstructura) { return; }
    this.programaActual.grupos.push({ titulo: 'NUEVA GESTIÓN', actividades: [this.actividadVacia()] });
    this.notificar();
  }

  quitarGrupo(index: number): void {
    if (!this.puedeEditarEstructura) { return; }
    const grupo = this.programaActual.grupos[index];
    const quitar = () => {
      this.programaActual.grupos.splice(index, 1);
      this.notificar();
    };
    if (!grupo.actividades.length) { quitar(); return; }
    this.abrirConfirmacion({
      titulo: 'Eliminar gestión',
      mensaje: `Se eliminará "${grupo.titulo}" junto con sus ${grupo.actividades.length} actividades.`,
      textoBoton: 'Eliminar',
      tipo: 'peligro',
      pedirComentario: false,
      accion: () => quitar()
    });
  }

  agregarActividad(grupo: GrupoCalidad): void {
    if (!this.puedeEditarEstructura) { return; }
    grupo.actividades.push(this.actividadVacia());
    this.notificar();
  }

  quitarActividad(grupo: GrupoCalidad, index: number): void {
    if (!this.puedeEditarEstructura) { return; }
    grupo.actividades.splice(index, 1);
    this.notificar();
  }

  /** Marca como programados todos los días hábiles vacíos (L-V, sin feriados). */
  programarHabiles(actividad: ActividadCalidad): void {
    if (!this.puedeEditarEstructura) { return; }
    this.dias.forEach(d => {
      if (!d.finDeSemana && !this.esFeriado(d.numero) && !actividad.dias[d.numero]) {
        actividad.dias[d.numero] = 'P';
      }
    });
    this.notificar();
  }

  // ===== Feriados =====

  esFeriado(dia: number): boolean {
    return !!this.programaActual && this.programaActual.feriados.indexOf(dia) >= 0;
  }

  toggleFeriado(dia: number): void {
    if (!this.puedeEditarEstructura) { return; }
    const f = this.programaActual.feriados;
    const i = f.indexOf(dia);
    if (i >= 0) { f.splice(i, 1); } else { f.push(dia); f.sort((x, y) => x - y); }
    this.notificar();
  }

  // ===== Pintado de celdas (clic o arrastre) =====

  iniciarPintado(ev: MouseEvent, actividad: ActividadCalidad, dia: number): void {
    if (ev.button !== 0) { return; }
    const actual = actividad.dias[dia] || '';
    if (!this.puedeMarcar(actual) || !this.herramientas.length) { return; }
    ev.preventDefault();
    // Ya validado, "deshacer" vuelve a Programada; en programación, borra.
    const base: EstadoDia = this.programaActual.estado === 'validado' ? 'P' : '';
    this.valorArrastre = actual === this.herramienta ? base : this.herramienta;
    this.pintando = true;
    this.aplicar(actividad, dia);
  }

  continuarPintado(actividad: ActividadCalidad, dia: number): void {
    if (this.pintando) { this.aplicar(actividad, dia); }
  }

  @HostListener('document:mouseup')
  terminarPintado(): void {
    if (this.pintando) {
      this.pintando = false;
      this.notificar();
    }
  }

  private aplicar(actividad: ActividadCalidad, dia: number): void {
    if (!this.puedeMarcar(actividad.dias[dia] || '')) { return; }
    if (this.valorArrastre) {
      actividad.dias[dia] = this.valorArrastre;
    } else {
      delete actividad.dias[dia];
    }
  }

  // ===== Cálculos =====

  resumenActividad(actividad: ActividadCalidad): ResumenCalidad {
    const r: ResumenCalidad = { programadas: 0, cumplidas: 0, noRealizadas: 0 };
    this.dias.forEach(d => {
      const v = actividad.dias[d.numero];
      if (v === 'P' || v === '1' || v === 'NR') { r.programadas++; }
      if (v === '1') { r.cumplidas++; }
      if (v === 'NR') { r.noRealizadas++; }
    });
    return r;
  }

  resumenGrupo(grupo: GrupoCalidad): ResumenCalidad {
    return this.sumar(grupo.actividades.map(a => this.resumenActividad(a)));
  }

  resumenTotal(): ResumenCalidad {
    if (!this.programaActual) { return { programadas: 0, cumplidas: 0, noRealizadas: 0 }; }
    return this.sumar(this.programaActual.grupos.map(g => this.resumenGrupo(g)));
  }

  pct(valor: number, base: number): string {
    return base ? Math.round(valor * 100 / base) + '%' : 'NA';
  }

  claseDia(valor: EstadoDia): string {
    switch (valor) {
      case 'P': return 'dia-p';
      case '1': return 'dia-ok';
      case 'NR': return 'dia-nr';
      case 'NA': return 'dia-na';
      default: return '';
    }
  }

  textoDia(valor: EstadoDia): string {
    return valor === 'P' ? '' : (valor || '');
  }

  textoEstado(fase: FasePrograma): string {
    if (fase === 'pendiente') { return 'Pendiente de validación'; }
    if (fase === 'validado') { return 'Programa validado'; }
    return 'Borrador de programación';
  }

  /**
   * Resumen del mes (como el Programa SSO):
   * avance programado = programadas con fecha <= hoy / total; avance real = cumplidas / total;
   * promedio por ítem = promedio del % de cada gestión (que es el promedio de sus actividades).
   */
  avanceMes(): { programadas: number; cumplidas: number; hastaHoy: number; pctProgramado: number; pctReal: number; promedio: number } {
    const p = this.programaActual;
    const res = { programadas: 0, cumplidas: 0, hastaHoy: 0, pctProgramado: 0, pctReal: 0, promedio: null as number };
    if (!p) { return res; }

    const partes = p.mes.split('-');
    const claveP = Number(partes[0]) * 12 + Number(partes[1]);
    const ahora = new Date();
    const claveHoy = ahora.getFullYear() * 12 + ahora.getMonth() + 1;
    const limite = claveP < claveHoy ? 31 : (claveP > claveHoy ? 0 : ahora.getDate());

    let sumaGrupos = 0;
    let nGrupos = 0;
    p.grupos.forEach(g => {
      let sumaAct = 0;
      let nAct = 0;
      g.actividades.forEach(a => {
        const r = this.resumenActividad(a);
        res.programadas += r.programadas;
        res.cumplidas += r.cumplidas;
        if (r.programadas) { sumaAct += r.cumplidas * 100 / r.programadas; nAct++; }
        this.dias.forEach(d => {
          const v = a.dias[d.numero];
          if ((v === 'P' || v === '1' || v === 'NR') && d.numero <= limite) { res.hastaHoy++; }
        });
      });
      if (nAct) { sumaGrupos += sumaAct / nAct; nGrupos++; }
    });

    res.pctProgramado = res.programadas ? Math.round(res.hastaHoy * 100 / res.programadas) : 0;
    res.pctReal = res.programadas ? Math.round(res.cumplidas * 100 / res.programadas) : 0;
    res.promedio = nGrupos ? Math.round(sumaGrupos / nGrupos) : null;
    return res;
  }

  claseSemaforo(pct: number): string {
    if (pct === null || pct === undefined) { return 'pct-na'; }
    if (pct >= 90) { return 'pct-ok'; }
    if (pct >= 75) { return 'pct-medio'; }
    return 'pct-bajo';
  }

  textoFase(fase: FasePrograma): string {
    switch (fase) {
      case 'borrador': return 'En programación';
      case 'pendiente': return 'Por validar';
      case 'validado': return 'Validado';
      default: return '';
    }
  }

  nombreMes(mes: string): string {
    if (!mes) { return ''; }
    const partes = mes.split('-');
    return `${this.meses[Number(partes[1]) - 1]} ${partes[0]}`;
  }

  mesHoy(): string {
    const d = new Date();
    return `${d.getFullYear()}-${('0' + (d.getMonth() + 1)).slice(-2)}`;
  }

  notificar(): void {
    this.erroresProgramacion = [];
    this.programasChange.emit(this.programas);
    this.programarGuardado();
  }

  trackByIndex(index: number): number {
    return index;
  }

  // ===== Privados =====

  private nombreUsuario(): string {
    return (this.usuarioActual || '').trim() || 'Usuario';
  }

  private sumar(lista: ResumenCalidad[]): ResumenCalidad {
    return lista.reduce((t, r) => ({
      programadas: t.programadas + r.programadas,
      cumplidas: t.cumplidas + r.cumplidas,
      noRealizadas: t.noRealizadas + r.noRealizadas
    }), { programadas: 0, cumplidas: 0, noRealizadas: 0 });
  }

  private calcularDias(mes: string): DiaMes[] {
    const partes = mes.split('-');
    const anio = Number(partes[0]);
    const m = Number(partes[1]);
    const total = new Date(anio, m, 0).getDate();
    const ahora = new Date();
    const diaHoy = ahora.getFullYear() === anio && ahora.getMonth() + 1 === m ? ahora.getDate() : 0;
    const res: DiaMes[] = [];
    for (let d = 1; d <= total; d++) {
      const wd = new Date(anio, m - 1, d).getDay();
      res.push({ numero: d, letra: this.letras[wd], finDeSemana: wd === 0 || wd === 6, hoy: d === diaHoy });
    }
    return res;
  }

  /** Feriados de Chile del mes ('YYYY-MM'), con el mismo cálculo del Control de asistencia / Programa SSO. */
  private feriadosDelMes(mes: string): number[] {
    const partes = (mes || '').split('-');
    const anio = Number(partes[0]);
    const m = Number(partes[1]);
    const res: number[] = [];
    if (!anio || !m) { return res; }
    try {
      Object.keys(getFeriadosChile(anio) || {}).forEach(f => {
        const p = f.split('-');
        if (Number(p[0]) === m) {
          const dia = Number(p[1]);
          if (dia && res.indexOf(dia) < 0) { res.push(dia); }
        }
      });
    } catch (e) {
      console.error('[programa-calidad] feriados de Chile', e);
    }
    return res.sort((x, y) => x - y);
  }

  private actividadVacia(): ActividadCalidad {
    return { nombre: '', frecuencia: 'DIARIO', dias: {} };
  }

  private plantillaBase(): GrupoCalidad[] {
    const a = (nombre: string, frecuencia: string): ActividadCalidad => ({ nombre, frecuencia, dias: {} });
    return [
      {
        titulo: 'GESTIÓN OPERATIVA',
        actividades: [
          a('Programación diaria y avances', 'DIARIO'),
          a('Reunión instrucciones diarias', 'DIARIO'),
          a('PRE JOB - ART diaria', 'DIARIO'),
          a('Reunión diaria de planificación de obra', 'DIARIO')
        ]
      },
      {
        titulo: 'GESTIÓN DE VALIDACIÓN',
        actividades: [
          a('Seguimiento m3 depositados en vertedero', 'SEGÚN NECESIDADES'),
          a('Seguimiento m2 removidos', 'DIARIO'),
          a('Recepciones de Punch List', 'ENTREGA SECTOR'),
          a('Control de salida residuos', 'SEGÚN NECESIDADES'),
          a('Uso de agua industrial', 'MENSUAL'),
          a('Seguimiento cierre vertedero', 'SEGÚN EETT'),
          a('Seguimiento m2 cobertura área arqueológica', 'SEGÚN EETT')
        ]
      },
      {
        titulo: 'GESTIÓN ADMINISTRATIVA',
        actividades: [
          a('Informe término de turno', 'POR TURNO'),
          a('Informe mensual', 'MENSUAL'),
          a('Reunión de coordinación de obra', 'SEMANAL'),
          a('Reunión de contrato', 'POR TURNO'),
          a('Entrega documental a ITO', 'SEGÚN NECESIDADES'),
          a('Consolidación del Dossier de Calidad de Obra', 'SEGÚN NECESIDADES'),
          a('Planilla control documental', 'SEGÚN NECESIDADES')
        ]
      }
    ];
  }
}