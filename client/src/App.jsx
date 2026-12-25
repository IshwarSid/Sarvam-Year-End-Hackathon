function App() {
  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100 p-6">
      <div className="max-w-lg w-full rounded-2xl border border-slate-800 bg-slate-900 p-8 shadow-xl">
        <span className="inline-flex items-center rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-400 ring-1 ring-inset ring-emerald-500/20">
          Project Initialized
        </span>
        <h1 className="mt-4 text-3xl font-bold tracking-tight text-white">
          NoticeDiff AI
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          Personalized academic notice intelligence system. Frontend is running
          with React, Vite, and Tailwind CSS.
        </p>
      </div>
    </main>
  );
}

export default App;
